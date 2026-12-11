// Customer business logic: customers, milk entries, other items, payments, bills and card scanning.
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import Tesseract from 'tesseract.js';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { UniqueConstraintViolationException } from '@mikro-orm/core';
import { Customer, NotificationChannel } from '../entities/customer.entity.js';
import { Distributor } from '../entities/distributor.entity.js';
import { User } from '../entities/user.entity.js';
import { MilkEntry } from '../entities/milk-entry.entity.js';
import { PaymentEntry } from '../entities/payment-entry.entity.js';
import { CreateCustomerDto } from './dto/create-customer.dto.js';
import { BulkCustomerItemDto } from './dto/bulk-create-customers.dto.js';
import { UpdateCustomerDto } from './dto/update-customer.dto.js';
import { CreateMilkEntryDto } from './dto/create-milk-entry.dto.js';
import { CreatePaymentEntryDto } from './dto/create-payment-entry.dto.js';
import { randomUUID } from 'node:crypto';
import { SettingsService } from '../settings/settings.service.js';
import { SendWhatsAppDto } from './dto/send-whatsapp.dto.js';
import { WhatsAppService } from '../whatsapp/whatsapp.service.js';
import {
  calculateCustomerLedger,
  calculateEntryTotal,
  roundToCurrency,
  type RawMilkRecord,
} from '../utils/billing.utils.js';
import type { CreateOtherItemDto } from './dto/create-other-item.dto.js';
import { planSummary } from '../distributors/plan.js';
import { dairyOf } from '../guards/jwt-auth.guard.js';

type LedgerRow = {
  cid: string;
  d: string;
  liters: string | number;
  total: string | number;
  kind?: 'milk' | 'other' | 'other_item';
  id?: string | null;
  name?: string | null;
};

export type OtherItem = {
  id: string;
  entryDate: string;
  name: string;
  amount: number;
};

/** Business logic for customers, milk entries, other items, payments and bills. */
/**
 * Space OCR leaves before a Gujarati / Hindi vowel sign or mark, or after a virama (halant)
 * before the next consonant; removing it rejoins the letter.
 */
const INDIC_MARK_GAP =
  /[ \t]+(?=[ऀ-ःऺ-ॏ॑-ॗॢॣઁ-ઃ઼ા-્ૢૣ])|(?<=[्્])[ \t]+(?=[क-हक़-य़ક-હ])/g;

/** Below this Tesseract confidence (0-100) a scanned row is marked for the user to check. */
const LOW_OCR_CONFIDENCE = 60;

/** Sent when no milk card was found in the uploaded photos. */
const NOT_A_CARD_MESSAGE =
  'This photo does not look like a milk card. Upload a clear photo of a milk card that shows the customer name and mobile or milk.';

@Injectable()
export class CustomersService {
  constructor(
    @InjectRepository(Customer)
    private readonly customers: EntityRepository<Customer>,
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
    @InjectRepository(User)
    private readonly users: EntityRepository<User>,
    @InjectRepository(MilkEntry)
    private readonly entries: EntityRepository<MilkEntry>,
    @InjectRepository(PaymentEntry)
    private readonly payments: EntityRepository<PaymentEntry>,
    private readonly settingsService: SettingsService,
    private readonly whatsappService: WhatsAppService,
  ) {}

  private readonly logger = new Logger(CustomersService.name);
  private ocrQueue: Promise<unknown> = Promise.resolve();

  /** Runs OCR jobs one at a time. */
  private enqueueOcr<T>(task: () => Promise<T>): Promise<T> {
    const next = this.ocrQueue.then(task, task);
    this.ocrQueue = next.catch(() => undefined);
    return next;
  }

  /** A paid plan and the free trial (Starter: 100) cap active customers; lapsed plans don't. */
  private async assertCustomerRoom(distributor: Distributor, adding: number) {
    const plan = planSummary(distributor.plan!);
    if (plan.status === 'expired' || plan.customers === null || adding <= 0)
      return;
    const have = await this.customers.count({ distributor, isActive: true });
    if (have + adding > plan.customers)
      throw new ForbiddenException(
        `Your plan allows ${plan.customers} customers and you have ${have}. Upgrade your plan in Settings to add more.`,
      );
  }

  /** Adds many customers in one request. */
  async bulkCreate(userId: string, dtos: BulkCustomerItemDto[]) {
    const distributor = await this.distributorFor(userId);
    await this.assertCustomerRoom(
      distributor,
      dtos.filter((d) => d.name?.trim()).length,
    );
    const settings = await this.settingsService.valuesFor(userId);
    const user = await this.userFor(userId);
    const em = this.customers.getEntityManager();

    const runBulk = async (txEm: typeof em) => {
      const existingCustomers =
        txEm !== em
          ? await txEm.find(
              Customer,
              { distributor },
              { fields: ['uniqueNumber'] },
            )
          : await this.customers.find(
              { distributor },
              { fields: ['uniqueNumber'] },
            );

      const existingNumbers = new Set(
        existingCustomers.map((c) => String(c.uniqueNumber || '').trim()),
      );
      let nextNum =
        existingCustomers.reduce((highest, customer) => {
          const number = Number.parseInt(customer.uniqueNumber, 10);
          return Number.isInteger(number) && number > highest
            ? number
            : highest;
        }, 0) + 1;

      const created: Customer[] = [];
      for (const dto of dtos) {
        if (!dto.name || !dto.name.trim()) continue;
        const cleanPhone = (dto.phoneNumber || '').trim();
        const customNum = (dto.uniqueNumber || '').trim();
        const isPositiveInt = /^[1-9]\d*$/.test(customNum);

        let assignedNum = customNum;
        if (!isPositiveInt || existingNumbers.has(assignedNum)) {
          while (existingNumbers.has(String(nextNum))) {
            nextNum++;
          }
          assignedNum = String(nextNum++);
        }
        existingNumbers.add(assignedNum);

        const liters =
          dto.liters !== undefined &&
          dto.liters !== null &&
          Number(dto.liters) > 0
            ? Number(dto.liters)
            : Number(settings.defaultLiters || 1);
        const price =
          dto.price !== undefined &&
          dto.price !== null &&
          Number(dto.price) >= 0
            ? Number(dto.price)
            : Number(settings.defaultPrice || 0);

        const customer = this.customers.create({
          cid: randomUUID(),
          distributor,
          user,
          name: dto.name.normalize('NFC').trim(),
          uniqueNumber: assignedNum,
          liters,
          price,
          phoneNumber: cleanPhone || undefined,
          notificationChannel: (dto.notificationChannel ||
            'whatsapp') as NotificationChannel,
          isActive: true,
        });
        txEm.persist(customer);
        created.push(customer);
      }

      if (created.length > 0) {
        await txEm.flush();
      }
      return created;
    };

    try {
      const created: Customer[] =
        typeof (em as any).transactional === 'function'
          ? await (em as any).transactional(runBulk)
          : await runBulk(em);

      return {
        success: true,
        count: created.length,
        customers: created.map((c: Customer) => this.serialize(c)),
      };
    } catch (err) {
      if (err instanceof UniqueConstraintViolationException) {
        throw new ConflictException(
          'Customer number conflict detected. Please refresh and try again.',
        );
      }
      throw err;
    }
  }

  /** True for JPEG, PNG or WebP bytes. */
  private isSupportedImageBuffer(buf: Buffer): boolean {
    if (!buf || buf.length < 64) return false;
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng =
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isGif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46;
    const isBmp = buf[0] === 0x42 && buf[1] === 0x4d;
    const isWebp =
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP';
    return isJpeg || isPng || isGif || isBmp || isWebp;
  }

  /** Pulls name, phone, liters and price out of OCR text from a paper card. */
  parseScannedCardText(
    rawOcrText: string,
    defaults: { defaultLiters: number; defaultPrice: number },
  ): {
    name: string;
    phoneNumber: string;
    liters: number;
    price: number;
    /** True when a value was guessed (no label) or OCR was unsure: the user should check this row. */
    needsReview: boolean;
  } | null {
    const convertDigits = (str: string): string => {
      const map: Record<string, string> = {
        '૦': '0',
        '૧': '1',
        '૨': '2',
        '૩': '3',
        '૪': '4',
        '૫': '5',
        '૬': '6',
        '૭': '7',
        '૮': '8',
        '૯': '9',
        '०': '0',
        '१': '1',
        '२': '2',
        '३': '3',
        '४': '4',
        '५': '5',
        '६': '6',
        '७': '7',
        '८': '8',
        '९': '9',
      };
      return (str || '').replace(/[૦-૯०-९]/g, (ch) => map[ch] || ch);
    };

    const text = convertDigits((rawOcrText || '').normalize('NFC'))
      // OCR splits conjuncts and vowel signs off their letter ("ર ા મ", "ક્ ષ"): rejoin them.
      .replace(INDIC_MARK_GAP, '')
      // Tesseract reads Gujarati digit ૨ as the identical-looking letter ર next to digits or standalone
      .replace(/(?<=\d)ર|ર(?=\d)|(?<![઀-૿‌‍])ર(?![઀-૿‌‍.])/g, '2')
      // Gujarati visarga ઃ is commonly written as a colon ("નામઃ")
      .replace(/ઃ/g, ':');
    const lower = text.toLowerCase();

    // Reject app screenshots or clearly non-card UI images
    const strongUiPhrases = [
      'gemini api key',
      'aistudio.google.com',
      'paste gemini',
      'daily reminder',
      'ડેઇલી રિમાઇન્ડર',
      'રિમાઇન્ડર સેવ કરો',
      'collection progress',
      'સંગ્રહ પ્રગતિ',
      'quick actions',
      'ઝડપી ક્રિયાઓ',
      'extracted customers',
      'મેળવેલ ગ્રાહકો',
      'confirm & add all',
      'ખાતરી કરો અને બધા ઉમેરો',
      'no cards uploaded',
      'હજુ સુધી કોઈ કાર્ડ',
      'bulk milk card',
      'બલ્ક મિલ્ક કાર્ડ',
      'check for updates',
      'account balance overview',
      'add with last entry',
      'replace entry',
      'search google photos',
      'welcome back',
      'ફરી સ્વાગત છે',
      'view bill & entries',
      'create account',
      'already have an account',
      'send test notification',
      'dairy desk',
      'ડેરી ડેસ્ક',
      'milk defaults',
      'record milk',
      'ડિફૉલ્ટ લિટર',
      'પ્રતિ લિટર ભાવ',
      'ગ્રાહક ઉમેરો',
      'એન્ટ્રી',
      'ચૂકતે',
    ];
    if (strongUiPhrases.some((phrase) => lower.includes(phrase))) {
      return null;
    }

    const lines = text
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (lines.length === 0) return null;

    // 1. Mobile Phone Number (10-digit Indian mobile starting with 6-9)
    let extractedPhone = '';
    let phoneFromLabel = false;
    const phoneLabelLineRegex =
      /(?:mobile|mob\.?|phone|contact|mo\.?|whatsapp|મોબાઈલ|મોબાઇલ|મો\.?|ફોન|વોટ્સએપ|मोबाइल|मो\.?|फ़ोन|फोन|संपर्क)/i;
    for (const line of lines) {
      if (!phoneLabelLineRegex.test(line)) continue;
      const digits = line.replace(/\D/g, '');
      const m =
        digits.match(/^(?:91|0)?([6-9]\d{9})$/) ||
        digits.match(/(?:^|91|0)([6-9]\d{9})/);
      if (m) {
        extractedPhone = m[1];
        phoneFromLabel = true;
        break;
      }
    }
    if (!extractedPhone) {
      const phoneMatch = text.match(
        /(?<!\d)(?:(?:\+?91|0)[\s-]?)?([6-9]\d{4}[\s-]?\d{5}|[6-9]\d{9})(?!\d)/,
      );
      if (phoneMatch) {
        extractedPhone = phoneMatch[1].replace(/[\s-]/g, '');
      }
    }

    // 2. Liters (daily milk quantity) - skip price/rate lines to avoid confusing ₹60/Liter with 60L
    let extractedLiters: number | null = null;
    const priceLineHintRegex =
      /(?<![A-Za-z\u0A80-\u0AFF\u0900-\u097F])(?:rate|price|rs\.?|₹|ભાવ|દર|રૂ\.?|રકમ|दर|भाव|कीमत|रु\.?)/i;
    const litersLabelRegex =
      /(?<![A-Za-z\u0A80-\u0AFF\u0900-\u097F])(?:daily\s*milk|daily\s*(?:qty|quantity)|milk\s*(?:qty|quantity)?|liters?|ltrs?|ltr|દૈનિક\s*દૂધ|દૈનિક\s*જથ્થો|દૈનિક\s*જથૂથો|દૂધનો\s*જથ્થો|દૂધ|જથ્થો|જથૂથો|લિટર|લીટર|લટિર|दैनिक\s*दूध|दूध\s*की\s*मात्रा|दूध|मात्रा|लीटर|लिटर|लटिर)\s*[:=\-|.\s]*([0-9]+(?:[.,][0-9]+)?)\s*(ml|મિલી|મિ\.લી|मि\.?ली\.?)?/i;
    const litersUnitRegex =
      /([0-9]+(?:[.,][0-9]+)?)\s*(?:liters?|ltrs?|ltr|લિં?ટર|લીટર|લટિર|લી\.|લિ\.|लीटर|लिटर|लटिर|ली\.|लि\.|ml|મિલી|मि\.?ली\.?)/i;

    for (const line of lines) {
      const hasRateHint =
        priceLineHintRegex.test(line) &&
        !/(?:daily|દૈનિક|દૂધ|જથ્થો|જથૂથો|दैनिक|दूध|मात्रा)/i.test(line);
      if (hasRateHint) continue;
      const lm = line.match(litersLabelRegex) || line.match(litersUnitRegex);
      if (lm) {
        let parsed = parseFloat(lm[1].replace(',', '.'));
        const unit = (lm[2] || '').toLowerCase();
        if (unit.includes('ml') || unit.includes('મિ') || unit.includes('मि')) {
          parsed = parsed / 1000;
        }
        if (!Number.isNaN(parsed) && parsed > 0 && parsed <= 100) {
          extractedLiters = Math.round(parsed * 100) / 100;
          break;
        }
      }
    }

    // 3. Rate / Price per liter
    let extractedPrice: number | null = null;
    const priceRegex =
      /(?<![A-Za-z\u0A80-\u0AFF\u0900-\u097F])(?:rate(?:\s*per\s*liter)?|price|rs\.?|₹|ભાવ|દર|રૂ\.?|ર\.|दर|भाव|कीमत|रु\.?)\s*[:=\-|.\s]*([0-9]+(?:[.,][0-9]+)?)/i;
    for (const line of lines) {
      const lineDigits = line.replace(/\D/g, '');
      if (extractedPhone && lineDigits.includes(extractedPhone)) continue;
      const pm = line.match(priceRegex);
      if (pm) {
        const parsed = parseFloat(pm[1].replace(',', '.'));
        if (!Number.isNaN(parsed) && parsed > 0 && parsed <= 500) {
          extractedPrice = Math.round(parsed * 100) / 100;
          break;
        }
      }
    }

    // 4. Customer Name (English, Gujarati, or Hindi) - STRICTLY REQUIRED
    const cleanCandidate = (cand: string): string => {
      if (!cand) return '';
      let c = cand
        .replace(/(?:(?:\+?91|0)[\s-]?)?[6-9]\d{4}[\s-]?\d{5}|[6-9]\d{9}/g, ' ')
        .replace(
          /^[|[\]【】\s.:_\-—=~*#/\\;,]+|[|[\]【】\s.:_\-—=~*#/\\;,]+$/g,
          '',
        )
        .replace(/^(?:mr|mrs|ms|smt)\.?\s+/i, '')
        .replace(/\s+/g, ' ')
        .trim();

      if (!c || c.length > 60) return '';
      // Reject numbers/addresses/dates masquerading as customer names
      if (/\d/.test(c)) return '';

      const headerBlacklist =
        /^(?:muster\s*card|monthly\s*milk\s*card|milk\s*card|dudh\s*card|દૂધ\s*કાર્ડ|दूध\s*कार्ड|name\s*of\s*(?:the\s*)?(?:worker|factory)|factory|worker|address|monthly\s*pay|pay|month|date|present|adv|advance|balance|total\s*pay|total|signature|receiver|thumb|impression|morning|evening|liters?|ltr|rate|price|rs|rupees|dairy|passbook|farm|customer|mobile|phone|number|required|settings|reminder|cow|buffalo|ગ્રાહક|નામ|સરનામું|તારીખ|માસ|મહિનો|લિટર|લીટર|ભાવ|દર|રકમ|કુલ|બાકી|ચૂકવેલ|સવાર|સાંજ|સહી|અંગૂઠો|દૂધ|ખાતા|ખાતા\s*નં|સભ્ય|અ\.નં|નં|મોબાઈલ|મોબાઇલ|ફોન|ડેરી|ફાર્મ|ગાય|ભેંસ|ગ્રાહકનું\s*નામ|ग्राहक|नाम|पता|तारीख|दिनांक|मास|महीना|लीटर|लिटर|भाव|दर|रकम|कुल|बाकी|सुबह|शाम|हस्ताक्षर|दूध|मोबाइल|फ़ोन|फोन|डेयरी|फार्म|गाय|भैंस|ग्राहक\s*का\s*नाम|or\s*customer\s*number|gemini\s*api\s*key\s*required|settings\s*noti|shree\s*gokul\s*dairy|શ્રી\s*ગોકુલ\s*ડેરી|श्री\s*गोकुल\s*डेयरी)$/i;
      if (headerBlacklist.test(c)) return '';

      const lettersOnly = c.replace(/[^A-Za-z\u0A80-\u0AFF\u0900-\u097F]/g, '');
      if (lettersOnly.length < 2) return '';

      // Reject excessive non-letter garbage symbols
      const nonSpace = c.replace(/\s/g, '');
      // Zero-width joiners are part of some Gujarati / Hindi conjuncts, not junk.
      const validScriptChars = c.replace(
        /[^A-Za-z\u0A80-\u0AFF\u0900-\u097F\u200C\u200D.'-]/g,
        '',
      );
      if (
        nonSpace.length > 0 &&
        validScriptChars.length / nonSpace.length < 0.7
      ) {
        return '';
      }

      // Reject pure single-letter gibberish tokens like "a b c d"
      const tokens = c.split(' ').filter(Boolean);
      if (tokens.length >= 3 && tokens.every((t) => t.length === 1)) {
        return '';
      }

      return c;
    };

    let extractedName = '';
    let nameFromLabel = false;
    const multiWordNameLabelRegex =
      /(?:customer\s*name|cust\.?\s*name|member\s*name|holder\s*name|client\s*name|account\s*holder|name\s*of\s*(?:the\s*)?worker|worker\s*name|ગ્રાહકનું\s*નામ|ગ્રાહક\s*નું\s*નામ|ગ્રાહક\s*નામ|સભ્યનું\s*નામ|ग्राहक\s*का\s*नाम|ग्राहक\s*नाम|सदस्य\s*का\s*नाम)\s*[:=\-|.\s]+(.+)$/i;
    const singleWordGujHinNameRegex =
      /(?:^|[\s|\].:-])(?:નામ|नाम)\s*(?:[:=\-|.]+\s*|\s+)(.+)$/;
    const singleWordEngNameRegex = /^[|[\]\s]*name\s*[:=\-|.]+\s*(.+)$/i;
    const singleWordEngSpaceNameRegex =
      /^[|[\]\s]*name\s+([A-Za-z\u0A80-\u0AFF\u0900-\u097F].+)$/i;
    const labelOnlyLineRegex =
      /^[|[\]\s]*(?:customer\s*name|cust\.?\s*name|member\s*name|holder\s*name|name|ગ્રાહકનું\s*નામ|ગ્રાહક\s*નું\s*નામ|ગ્રાહક\s*નામ|સભ્યનું\s*નામ|નામ|ग्राहक\s*का\s*नाम|ग्राहक\s*नाम|सदस्य\s*का\s*नाम|नाम)\s*[:=\-|.]*$/i;

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const match =
        line.match(multiWordNameLabelRegex) ||
        line.match(singleWordGujHinNameRegex) ||
        line.match(singleWordEngNameRegex) ||
        line.match(singleWordEngSpaceNameRegex);
      if (match) {
        const cand = cleanCandidate(match[1]);
        if (cand) {
          extractedName = cand;
          nameFromLabel = true;
          break;
        }
      }
      if (labelOnlyLineRegex.test(line) && idx + 1 < lines.length) {
        const cand = cleanCandidate(lines[idx + 1]);
        if (cand) {
          extractedName = cand;
          nameFromLabel = true;
          break;
        }
      }
    }

    // Fallback for unlabelled / cropped milk cards: a name line is only taken when the photo
    // also shows something from a milk card (mobile, milk, price or a card heading). A line of
    // words alone (a shop sign, a chat, a photo of anything) is not a card.
    const cardHeadingRegex =
      /(?:milk\s*card|dudh\s*card|દૂધ\s*કાર્ડ|दूध\s*कार्ड)/i;
    const hasCardSignal =
      Boolean(extractedPhone) ||
      extractedLiters !== null ||
      extractedPrice !== null ||
      cardHeadingRegex.test(text);
    if (!extractedName) {
      const nonPersonHintRegex =
        /(?:dairy|ડેરી|डेयरी|farm|ફાર્મ|फार्म|milk|દૂધ|दूध|road|રોડ|रोड|nagar|નગર|नगर|society|સોસાયટી|सोसायटी|apt|apartment|એપાર્ટમેન્ટ|flat|ફ્લેટ|फ्लैट|village|ગામ|गांव|rajkot|ahmedabad|surat|vadodara|jaipur|bhavnagar|jamnagar|cow|buffalo|ગાય|ભેંસ|गाय|भैंस|address|સરનામું|पता|date|તારીખ|दिनांक|bill|total|કુલ|कुल)/i;
      const phoneIdx = extractedPhone
        ? lines.findIndex((l) => l.replace(/\D/g, '').includes(extractedPhone))
        : -1;
      const searchIndices =
        phoneIdx > 0
          ? [
              phoneIdx - 1,
              ...lines.map((_, i) => i).filter((i) => i !== phoneIdx - 1),
            ]
          : lines.map((_, i) => i);

      for (const idx of searchIndices) {
        const line = lines[idx];
        if (nonPersonHintRegex.test(line)) continue;
        const cand = cleanCandidate(line);
        const words = cand.split(' ').filter(Boolean);
        if (cand && words.length >= 1 && words.length <= 4 && hasCardSignal) {
          extractedName = cand;
          break;
        }
      }
    }

    // Strict validation: if no customer name is detected, reject the card completely
    if (!extractedName) {
      return null;
    }

    return {
      name: extractedName,
      phoneNumber: extractedPhone,
      liters: extractedLiters ?? defaults.defaultLiters,
      price: extractedPrice ?? defaults.defaultPrice,
      needsReview:
        !nameFromLabel || (Boolean(extractedPhone) && !phoneFromLabel),
    };
  }

  /** OCRs card photos and returns the customers found. */
  async scanCards(userId: string, images: string[], _apiKey?: string) {
    const settings = await this.settingsService.valuesFor(userId);
    const distributor = await this.distributorFor(userId);

    const defaultLiters =
      Number(settings.defaultLiters) > 0 ? Number(settings.defaultLiters) : 1.0;
    const defaultPrice =
      Number(settings.defaultPrice) >= 0 ? Number(settings.defaultPrice) : 0.0;

    let nextNum = await this.nextNumericUniqueNumber(distributor);
    const existingCustomers = await this.customers.find(
      { distributor },
      { fields: ['uniqueNumber'] },
    );
    const existingNumbers = new Set(
      existingCustomers.map((c) => String(c.uniqueNumber || '').trim()),
    );

    const extractedCustomers: Array<{
      name: string;
      phoneNumber: string;
      liters: number;
      price: number;
      uniqueNumber: string;
      notificationChannel: string;
      needsReview: boolean;
    }> = [];

    let rejectedCount = 0;
    const validBuffers: Array<{ index: number; buffer: Buffer }> = [];

    for (let i = 0; i < images.length; i++) {
      const rawImg = images[i];
      if (!rawImg || rawImg.length <= 50) {
        rejectedCount++;
        continue;
      }
      try {
        let base64Data = rawImg;
        if (rawImg.includes(';base64,')) {
          base64Data = rawImg.split(';base64,')[1];
        }
        const imgBuffer = Buffer.from(base64Data, 'base64');
        if (!this.isSupportedImageBuffer(imgBuffer)) {
          rejectedCount++;
          continue;
        }
        validBuffers.push({ index: i, buffer: imgBuffer });
      } catch {
        rejectedCount++;
      }
    }

    if (validBuffers.length > 0) {
      await this.enqueueOcr(async () => {
        const worker = await Tesseract.createWorker(['eng', 'guj', 'hin']);
        try {
          for (const item of validBuffers) {
            try {
              // rotateAuto: phone photos are often sideways.
              const ocrResult = await worker.recognize(item.buffer, {
                rotateAuto: true,
              });
              const rawOcrText = ocrResult?.data?.text || '';
              // Tesseract's 0-100 trust in what it read; blurry or odd photos score low.
              const ocrConfidence = Number(ocrResult?.data?.confidence ?? 100);
              const parsed = this.parseScannedCardText(rawOcrText, {
                defaultLiters,
                defaultPrice,
              });
              if (!parsed) {
                rejectedCount++;
                continue;
              }

              while (existingNumbers.has(String(nextNum))) {
                nextNum++;
              }
              const assignedNum = String(nextNum++);
              existingNumbers.add(assignedNum);

              extractedCustomers.push({
                name: parsed.name,
                phoneNumber: parsed.phoneNumber,
                liters: parsed.liters,
                price: parsed.price,
                uniqueNumber: assignedNum,
                notificationChannel: 'whatsapp',
                needsReview:
                  parsed.needsReview || ocrConfidence < LOW_OCR_CONFIDENCE,
              });
            } catch (err: any) {
              this.logger.warn(
                `Card OCR extraction error: ${err?.message ?? err}`,
              );
              rejectedCount++;
            }
          }
        } finally {
          await worker.terminate();
        }
      });
    }

    if (extractedCustomers.length === 0) {
      return {
        success: false,
        message: NOT_A_CARD_MESSAGE,
        extractedCount: 0,
        customers: [],
        rejectedCount,
        nextCustomerNumber: nextNum,
        dairyDefaults: { defaultLiters, defaultPrice },
      };
    }

    return {
      success: true,
      extractedCount: extractedCustomers.length,
      reviewCount: extractedCustomers.filter((c) => c.needsReview).length,
      customers: extractedCustomers,
      rejectedCount,
      nextCustomerNumber: nextNum,
      dairyDefaults: { defaultLiters, defaultPrice },
    };
  }

  /** Adds a customer with the next customer number, within the plan's customer limit. */
  async create(
    userId: string,
    dto: CreateCustomerDto,
    attempt = 0,
  ): Promise<ReturnType<CustomersService['serialize']>> {
    const distributor = await this.distributorFor(userId);
    if (attempt === 0) await this.assertCustomerRoom(distributor, 1);
    const settings = await this.settingsService.valuesFor(userId);
    const uniqueNumber = await this.nextUniqueNumber(distributor);
    const customer = this.customers.create({
      cid: randomUUID(),
      distributor,
      user: await this.userFor(userId),
      name: dto.name.trim(),
      uniqueNumber,
      liters: dto.liters ?? settings.defaultLiters,
      price: dto.price ?? settings.defaultPrice,
      phoneNumber: dto.phoneNumber?.trim() || undefined,
      notificationChannel: dto.notificationChannel as NotificationChannel,
      isActive: true,
    });
    const em = this.customers.getEntityManager();
    try {
      em.persist(customer);
      await em.flush();
    } catch (err) {
      // Two phones on one account adding at once can pick the same next number: recompute it.
      if (attempt >= 2 || !(err instanceof UniqueConstraintViolationException))
        throw err;
      em.clear();
      return this.create(userId, dto, attempt + 1);
    }
    return this.serialize(customer);
  }

  /** Edits a customer's details. */
  async update(userId: string, customerId: string, dto: UpdateCustomerDto) {
    const customer = await this.customerFor(userId, customerId);
    if (dto.name !== undefined) customer.name = dto.name.trim();
    if (dto.liters !== undefined) customer.liters = dto.liters;
    if (dto.price !== undefined) customer.price = dto.price;
    // An empty mobile number removes it.
    if (dto.phoneNumber !== undefined)
      customer.phoneNumber = dto.phoneNumber?.trim() || (null as unknown as undefined);
    if (dto.notificationChannel !== undefined) {
      customer.notificationChannel =
        dto.notificationChannel as NotificationChannel;
    }
    await this.customers.getEntityManager().flush();
    return this.serialize(customer);
  }

  /** Upserts a day's milk entry; a repeated request id is ignored. */
  async createEntry(
    userId: string,
    customerId: string,
    dto: CreateMilkEntryDto,
  ) {
    const customer = await this.customerFor(userId, customerId);
    const distributor = await this.distributorFor(userId);
    const cleanDateStr = (dto.entryDate || '').slice(0, 10);
    const liters = roundToCurrency(Number(dto.liters) || 0);
    const price = roundToCurrency(Number(dto.price) || 0);
    const total = calculateEntryTotal(liters, price);

    // One atomic upsert on the (cid, entry_date) unique index replaces
    // select + load + transaction (~4 sequential DB round trips).
    // Default mode 'add' sums milk delivered again the same day (e.g. 5 + 3 = 8).
    const newLiters =
      dto.mode === 'replace'
        ? 'EXCLUDED.liters'
        : 'milk_entries.liters + EXCLUDED.liters';
    // With a requestId, claiming the ID and writing the entry is one statement, so both
    // commit or neither does; a retry of an applied request writes nothing.
    const claim = dto.requestId
      ? 'WITH claim AS (INSERT INTO entry_requests (request_id) VALUES (?::uuid) ON CONFLICT DO NOTHING RETURNING 1) '
      : '';
    const connection = this.entries.getEntityManager().getConnection();
    const rows = await connection.execute<
      Array<{
        eid: string;
        liters: string | number;
        price: string | number;
        total: string | number;
      }>
    >(
      `${claim}INSERT INTO milk_entries (eid, cid, did, uid, entry_date, liters, price, total)
       SELECT ?::uuid, ?::uuid, ?::uuid, ?::uuid, ?::date, ?::numeric, ?::numeric, ?::numeric
       ${claim ? 'WHERE EXISTS (SELECT 1 FROM claim)' : ''}
       ON CONFLICT (cid, entry_date) DO UPDATE SET
         updated_at = now(),
         liters = ${newLiters},
         price = EXCLUDED.price,
         total = CASE WHEN ${newLiters} > 0 AND EXCLUDED.price > 0
                      THEN ROUND((${newLiters}) * EXCLUDED.price, 2) ELSE 0 END
       RETURNING eid, liters, price, total`,
      [
        ...(dto.requestId ? [dto.requestId] : []),
        randomUUID(),
        customer.cid,
        distributor.did,
        userId,
        cleanDateStr,
        liters,
        price,
        total,
      ],
    );
    // Already applied: answer with the day's current entry, as the first call did.
    const row =
      rows[0] ??
      (
        await connection.execute<typeof rows>(
          'SELECT eid, liters, price, total FROM milk_entries WHERE cid = ?::uuid AND entry_date = ?::date',
          [customer.cid, cleanDateStr],
        )
      )[0];
    // Applied earlier, then deleted since: the request still succeeded.
    if (!row)
      return { id: null, entryDate: cleanDateStr, liters: 0, price, total: 0 };
    return {
      id: row.eid,
      entryDate: cleanDateStr,
      liters: Number(row.liters),
      price: Number(row.price),
      total: Number(row.total),
    };
  }

  /** A customer's milk entries, optionally for one month. */
  async listEntries(userId: string, customerId: string, month?: string) {
    const customer = await this.customerFor(userId, customerId);
    if (month && /^\d{4}-\d{2}$/.test(month.trim())) {
      const [yearStr, monthStr] = month.trim().split('-');
      const year = Number.parseInt(yearStr, 10);
      const m = Number.parseInt(monthStr, 10);
      const daysInMonth = new Date(year, m, 0).getDate();
      const lastDayStr = String(daysInMonth).padStart(2, '0');
      const startDate = new Date(`${yearStr}-${monthStr}-01T00:00:00.000Z`);
      const endDate = new Date(
        `${yearStr}-${monthStr}-${lastDayStr}T23:59:59.999Z`,
      );
      const entries = await this.entries.find(
        {
          customer,
          entryDate: { $gte: startDate, $lte: endDate },
        },
        { orderBy: { entryDate: 'ASC' } },
      );
      return entries.map((entry) => this.serializeEntry(entry));
    }

    const entries = await this.entries.find(
      { customer },
      { orderBy: { entryDate: 'DESC' }, limit: 31 },
    );
    return entries.map((entry) => this.serializeEntry(entry));
  }

  /** Deletes one milk entry of a customer. */
  async deleteEntry(userId: string, customerId: string, entryId: string) {
    const customer = await this.customerFor(userId, customerId);
    const distributor = await this.distributorFor(userId);
    const entry = await this.entries.findOne({
      eid: entryId,
      customer,
      distributor,
    });
    if (!entry) {
      throw new NotFoundException('Milk entry not found');
    }
    const em = this.entries.getEntityManager();
    em.remove(entry);
    await em.flush();
    return { success: true, message: 'Milk entry deleted successfully' };
  }

  /** A customer's milk entries for one calendar month. */
  async listEntriesForMonth(
    userId: string,
    customerId: string,
    year: number,
    month: number,
  ) {
    const customer = await this.customerFor(userId, customerId);
    const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
    const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
    const entries = await this.entries.find(
      {
        customer,
        entryDate: { $gte: startDate, $lte: endDate },
      },
      { orderBy: { entryDate: 'ASC' } },
    );
    return this.monthEntriesPayload(entries, year, month);
  }

  /** Same shape as GET /customers/:id/entries?year&month, shared with the monthly-bills bundle. */
  private monthEntriesPayload(
    entries: MilkEntry[],
    year: number,
    month: number,
  ) {
    const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
    const totalLiters = roundToCurrency(
      entries.reduce((sum, e) => sum + Number(e.liters || 0), 0),
    );
    const totalAmount = roundToCurrency(
      entries.reduce(
        (sum, e) =>
          sum +
          (e.total != null
            ? Number(e.total)
            : calculateEntryTotal(Number(e.liters || 0), Number(e.price || 0))),
        0,
      ),
    );
    return {
      year,
      month,
      daysInMonth: endDate.getUTCDate(),
      entriesCount: entries.length,
      totalLiters: Math.round((totalLiters + Number.EPSILON) * 100) / 100,
      totalAmount: Math.round((totalAmount + Number.EPSILON) * 100) / 100,
      entries: entries.map((entry) => this.serializeEntry(entry)),
    };
  }

  /** Sends a customer their milk entry on WhatsApp. */
  async notifyWhatsApp(
    userId: string,
    customerId: string,
    dto: SendWhatsAppDto,
  ) {
    const customer = await this.customerFor(userId, customerId);
    if (!customer.phoneNumber) {
      throw new NotFoundException('Customer has no phone number');
    }
    return this.whatsappService.sendMilkEntryMessage({
      phoneNumber: customer.phoneNumber,
      customerName: customer.name,
      liters: dto.liters,
      price: dto.price,
    });
  }

  /** All customers with this month's bill and running balance. */
  async list(userId: string, search?: string) {
    const distributor = await this.distributorFor(userId);
    const term = search?.trim();
    const where = term
      ? {
          distributor,
          $or: [
            { name: { $ilike: `%${term}%` } },
            { phoneNumber: { $ilike: `%${term}%` } },
            { uniqueNumber: { $ilike: `%${term}%` } },
          ],
        }
      : { distributor };

    const em = this.customers.getEntityManager();
    const conn =
      typeof em.getConnection === 'function' ? em.getConnection() : null;
    const todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
    }).format(new Date());
    // Compute live customer balance summaries (net balance due, advance, and status tags)
    // Same IST calendar as todayStr: the server clock is UTC, a month off for 5.5h on the 1st.
    const [curYear, curMonth] = todayStr.split('-').map(Number);

    // The four reads are independent: one database round trip instead of three.
    const [customers, todayEntries, { entries: entriesMap }, allPayments] =
      await Promise.all([
        this.customers.find(where, { orderBy: { uniqueNumber: 'ASC' } }),
        conn
          ? Promise.resolve()
              .then(() =>
                conn.execute<
                  Array<{
                    cid: string;
                    liters: number | string;
                    price: number | string;
                    total: number | string;
                  }>
                >(
                  'SELECT cid, liters, price, total FROM milk_entries WHERE did = ? AND entry_date = ?',
                  [distributor.did, todayStr],
                ),
              )
              .catch(() => [])
          : [],
        this.ledgerEntriesByCustomer(distributor.did, curYear, curMonth).catch(
          () => ({
            entries: new Map<string, RawMilkRecord[]>(),
            otherItems: new Map<string, OtherItem[]>(),
          }),
        ),
        Promise.resolve(
          this.payments?.find
            ? this.payments.find({
                distributor,
                $or: [
                  { year: { $lt: curYear } },
                  { year: curYear, month: { $lte: curMonth } },
                ],
              })
            : [],
        ).catch(() => []),
      ]);
    customers.sort((a, b) => {
      const numA = Number.parseInt(a.uniqueNumber, 10);
      const numB = Number.parseInt(b.uniqueNumber, 10);
      if (Number.isInteger(numA) && Number.isInteger(numB)) {
        return numA - numB;
      }
      return a.uniqueNumber.localeCompare(b.uniqueNumber);
    });
    const todayMap = new Map(todayEntries.map((e) => [e.cid, e]));

    const paymentsList = Array.isArray(allPayments) ? allPayments : [];

    const paymentsMap = new Map<
      string,
      Array<{
        year: number;
        month: number;
        receivedAmount: number;
        note?: string;
        receivedDate?: Date | string | null;
      }>
    >();
    for (const p of paymentsList) {
      const cid = this.extractCustomerId(p.customer);
      if (!paymentsMap.has(cid)) paymentsMap.set(cid, []);
      paymentsMap.get(cid)!.push({
        year: p.year,
        month: p.month,
        receivedAmount: Number(p.receivedAmount ?? 0),
        note: p.note ?? '',
        receivedDate: p.receivedDate,
      });
    }

    return customers.map((customer) => {
      const today = todayMap.get(customer.cid);
      const todayLiters = today != null ? Number(today.liters) : null;
      const todayPrice = today != null ? Number(today.price) : null;
      const todayTotal = today != null ? Number(today.total) : null;

      const defaultPrice = Number(customer.price ?? 0);
      const cEntries = entriesMap.get(customer.cid) ?? [];
      const cPayments = paymentsMap.get(customer.cid) ?? [];

      const ledger = calculateCustomerLedger({
        entries: cEntries,
        payments: cPayments,
        targetYear: curYear,
        targetMonth: curMonth,
        defaultPrice,
      });

      const balanceStatus =
        ledger.netBalanceDue > 0
          ? 'due'
          : ledger.netAdvance > 0
            ? 'advance'
            : 'settled';

      return {
        id: customer.cid,
        name: customer.name,
        uniqueNumber: customer.uniqueNumber,
        defaultLiters: Number(customer.liters),
        defaultPrice: Number(customer.price),
        hasTodayEntry: Boolean(today),
        todayLiters,
        todayPrice,
        todayTotal,
        liters: todayLiters != null ? todayLiters : Number(customer.liters),
        price: todayPrice != null ? todayPrice : Number(customer.price),
        phoneNumber: customer.phoneNumber,
        notificationChannel: customer.notificationChannel,
        netBalanceDue: ledger.netBalanceDue,
        netAdvance: ledger.netAdvance,
        balanceStatus,
        thisMonthBill: ledger.thisMonthBill,
        thisMonthPaid: ledger.thisMonthPaid,
        thisMonthDue: ledger.thisMonthDue,
        pastMonthsDue: ledger.pastMonthsDue,
        grossPastDue: ledger.grossPastDue,
        grossPastAdvance: ledger.grossPastAdvance,
        advanceApplied: ledger.advanceApplied,
        payableBeforeAdvance: ledger.payableBeforeAdvance,
      };
    });
  }

  /** Deletes a customer and their records. */
  async delete(userId: string, customerId: string) {
    const customer = await this.customerFor(userId, customerId);
    const em = this.customers.getEntityManager();
    const conn = em.getConnection();

    // 1. Direct atomic deletion of all child records to guarantee cascade without FK violations
    await conn
      .execute('DELETE FROM message_logs WHERE cid = ?', [customer.cid])
      .catch(() => {});
    await conn
      .execute('DELETE FROM payment_entries WHERE cid = ?', [customer.cid])
      .catch(() => {});
    await conn
      .execute('DELETE FROM milk_entries WHERE cid = ?', [customer.cid])
      .catch(() => {});
    await conn.execute('DELETE FROM customers WHERE cid = ?', [customer.cid]);

    // Clear unit of work identity map
    em.clear();

    return {
      success: true,
      message: 'Customer deleted successfully',
      deletedCustomerNumber: customer.uniqueNumber,
    };
  }

  /** Saves the month's total received (one row per customer per month). */
  async savePayment(
    userId: string,
    customerId: string,
    dto: CreatePaymentEntryDto,
  ) {
    const customer = await this.customerFor(userId, customerId);
    const distributor = await this.distributorFor(userId);
    const receivedDate = dto.receivedDate
      ? new Date(dto.receivedDate)
      : new Date();
    const now = new Date();
    // One upsert on the (cid, year, month) unique index instead of select + transaction (5 round
    // trips). Saving the month again, or from another phone at the same moment, updates the row;
    // an update without a note keeps the stored one.
    const [row] = await this.payments
      .getEntityManager()
      .getConnection()
      .execute<Array<{ pid: string; note: string | null; created_at: string }>>(
        `INSERT INTO payment_entries (pid, cid, did, uid, year, month, bill_amount, received_amount, note, received_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (cid, year, month) DO UPDATE SET
           bill_amount = EXCLUDED.bill_amount,
           received_amount = EXCLUDED.received_amount,
           note = CASE WHEN ?::boolean THEN EXCLUDED.note ELSE payment_entries.note END,
           received_date = EXCLUDED.received_date,
           updated_at = EXCLUDED.updated_at
         RETURNING pid, note, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`,
        [
          randomUUID(),
          customer.cid,
          distributor.did,
          userId,
          dto.year,
          dto.month,
          dto.billAmount,
          dto.receivedAmount,
          dto.note ?? '',
          receivedDate,
          now,
          now,
          dto.note !== undefined,
        ],
      );
    return {
      id: row.pid,
      customerId: customer.cid,
      year: dto.year,
      month: dto.month,
      billAmount: Number(dto.billAmount),
      receivedAmount: Number(dto.receivedAmount),
      note: row.note ?? '',
      receivedDate: receivedDate.toISOString(),
      createdAt: row.created_at,
      updatedAt: now.toISOString(),
    };
  }

  /** A customer's payment for one month, or null. */
  async getPayment(
    userId: string,
    customerId: string,
    year: number,
    month: number,
  ) {
    const customer = await this.customerFor(userId, customerId);
    try {
      const payment = await this.payments.findOne(
        {
          customer,
          year,
          month,
        },
        { populate: ['customer'] },
      );
      if (!payment) return null;
      return this.serializePayment(payment);
    } catch (_) {
      return null;
    }
  }

  /** All payments of a customer, newest first. */
  async listPayments(userId: string, customerId: string) {
    const customer = await this.customerFor(userId, customerId);
    try {
      const payments = await this.payments.find(
        { customer },
        { orderBy: { year: 'DESC', month: 'DESC' }, populate: ['customer'] },
      );
      return payments.map((p) => this.serializePayment(p));
    } catch (_) {
      return [];
    }
  }

  /** Deletes a customer's payment for one month. */
  async deletePayment(
    userId: string,
    customerId: string,
    options: { year?: number; month?: number },
  ) {
    const customer = await this.customerFor(userId, customerId);
    const where: Record<string, any> = { customer };
    if (options.year && options.month) {
      where.year = options.year;
      where.month = options.month;
    } else {
      throw new NotFoundException('Payment identifier required');
    }

    const payment = await this.payments.findOne(where);
    if (!payment) {
      throw new NotFoundException('Payment entry not found');
    }

    const em = this.payments.getEntityManager();
    em.remove(payment);
    await em.flush();
    return { success: true, message: 'Payment entry deleted successfully' };
  }

  /** The signed-in user's distributor; blocks deactivated accounts. */
  private async distributorFor(userId: string) {
    const user = await this.userFor(userId);
    if (user.isActive === false) {
      throw new UnauthorizedException(
        'Your account has been deactivated. Please contact support.',
      );
    }
    const distributor = await this.distributors.findOne(dairyOf(userId));
    if (!distributor) {
      throw new NotFoundException('Distributor account not found');
    }
    if (distributor.isActive === false) {
      throw new UnauthorizedException(
        'Your distributor account has been deactivated. Please contact support.',
      );
    }
    return distributor;
  }

  /**
   * Milk records for the ledger without loading full history as entities:
   * months before the target are summed in SQL (one row per customer-month),
   * the target month keeps raw daily rows so activeDays stays exact.
   */
  private async ledgerEntriesByCustomer(
    did: string,
    year: number,
    month: number,
  ) {
    const mm = String(month).padStart(2, '0');
    const monthStart = `${year}-${mm}-01`;
    const monthEnd = `${year}-${mm}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`;
    const conn = this.entries.getEntityManager().getConnection();
    // Other items join the ledger as liters=0 records: they add to each month's
    // bill (and so to dues/payments) without touching liters or activeDays.
    const rows = await conn.execute<Array<LedgerRow>>(
      `SELECT cid, to_char(entry_date, 'YYYY-MM-01') AS d, SUM(liters) AS liters, SUM(total) AS total,
              'milk' AS kind, NULL::uuid AS id, NULL::text AS name
         FROM milk_entries WHERE did = ? AND entry_date < ? GROUP BY cid, d
       UNION ALL
       SELECT cid, to_char(entry_date, 'YYYY-MM-DD') AS d, liters, total, 'milk', NULL, NULL
         FROM milk_entries WHERE did = ? AND entry_date >= ? AND entry_date <= ?
       UNION ALL
       SELECT cid, to_char(entry_date, 'YYYY-MM-01') AS d, 0, SUM(amount), 'other', NULL, NULL
         FROM other_item_entries WHERE did = ? AND entry_date < ? GROUP BY cid, d
       UNION ALL
       SELECT cid, to_char(entry_date, 'YYYY-MM-DD') AS d, 0, amount, 'other_item', id, name
         FROM other_item_entries WHERE did = ? AND entry_date >= ? AND entry_date <= ?`,
      [
        did,
        monthStart,
        did,
        monthStart,
        monthEnd,
        did,
        monthStart,
        did,
        monthStart,
        monthEnd,
      ],
    );
    return this.groupLedgerRows(rows);
  }

  /** Splits ledger rows per customer: all records for the ledger, plus the target month's named items. */
  private groupLedgerRows(rows: LedgerRow[]) {
    const entries = new Map<string, RawMilkRecord[]>();
    const otherItems = new Map<string, OtherItem[]>();
    for (const r of rows) {
      if (!entries.has(r.cid)) entries.set(r.cid, []);
      // total is NOT NULL in the schema, so price is never needed by the ledger here
      entries.get(r.cid)!.push({
        entryDate: r.d,
        liters: Number(r.liters),
        price: 0,
        total: Number(r.total),
      });
      if (r.kind === 'other_item') {
        if (!otherItems.has(r.cid)) otherItems.set(r.cid, []);
        otherItems.get(r.cid)!.push({
          id: String(r.id),
          entryDate: r.d,
          name: String(r.name),
          amount: Number(r.total),
        });
      }
    }
    for (const list of otherItems.values())
      list.sort((a, b) => a.entryDate.localeCompare(b.entryDate));
    return { entries, otherItems };
  }

  /** Bill fields that keep other items visibly separate from the milk amount. */
  private otherItemsFields(
    ledger: { thisMonthBill: number },
    items: OtherItem[],
  ) {
    const otherItemsTotal = roundToCurrency(
      items.reduce((sum, i) => sum + i.amount, 0),
    );
    return {
      milkBill: roundToCurrency(ledger.thisMonthBill - otherItemsTotal),
      otherItemsTotal,
      otherItems: items,
    };
  }

  /** Adds a non-milk charge (e.g. ghee) to a customer's day. */
  async addOtherItem(
    userId: string,
    customerId: string,
    dto: CreateOtherItemDto,
  ) {
    const customer = await this.customerFor(userId, customerId);
    const distributor = await this.distributorFor(userId);
    const entryDate = dto.entryDate.slice(0, 10);
    const amount = roundToCurrency(dto.amount);
    const rows = await this.entries
      .getEntityManager()
      .getConnection()
      .execute<Array<{ id: string }>>(
        `INSERT INTO other_item_entries (cid, did, uid, entry_date, name, amount)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
        [customer.cid, distributor.did, userId, entryDate, dto.name, amount],
      );
    return { id: rows[0].id, entryDate, name: dto.name, amount };
  }

  /** Removes a non-milk charge. */
  async deleteOtherItem(userId: string, customerId: string, itemId: string) {
    const customer = await this.customerFor(userId, customerId);
    const rows = await this.entries
      .getEntityManager()
      .getConnection()
      .execute<Array<{ id: string }>>(
        'DELETE FROM other_item_entries WHERE id = ? AND cid = ? RETURNING id',
        [itemId, customer.cid],
      );
    if (rows.length === 0) throw new NotFoundException('Item not found');
    return { success: true };
  }

  /** Loads the user or throws 404. */
  private async userFor(userId: string) {
    const user = await this.users.findOne({ uid: userId });
    if (!user) {
      throw new NotFoundException('User account not found');
    }
    return user;
  }

  /** Highest numeric customer number of the dairy, plus one. */
  private async nextNumericUniqueNumber(
    distributor: Distributor,
  ): Promise<number> {
    const customers = await this.customers.find(
      { distributor },
      { fields: ['uniqueNumber'] },
    );
    const highestNumber = customers.reduce((highest, customer) => {
      const number = Number.parseInt(customer.uniqueNumber, 10);
      return Number.isInteger(number) && number > highest ? number : highest;
    }, 0);
    return highestNumber + 1;
  }

  /** Next customer number as a string. */
  private async nextUniqueNumber(distributor: Distributor) {
    const num = await this.nextNumericUniqueNumber(distributor);
    return String(num);
  }

  /** Loads a customer that belongs to the user's dairy, or throws 404. */
  private async customerFor(userId: string, customerId: string) {
    const customer = await this.customers.findOne({
      cid: customerId,
      distributor: await this.distributorFor(userId),
    });
    if (!customer) throw new NotFoundException('Customer not found');
    return customer;
  }

  /** Customer as sent to the app. */
  private serialize(customer: Customer) {
    return {
      id: customer.cid,
      name: customer.name,
      uniqueNumber: customer.uniqueNumber,
      liters: customer.liters,
      price: customer.price,
      phoneNumber: customer.phoneNumber,
      notificationChannel: customer.notificationChannel,
    };
  }

  /** Milk entry as sent to the app. */
  private serializeEntry(entry: MilkEntry) {
    return {
      id: entry.eid,
      entryDate: this.serializeEntryDate(entry.entryDate),
      liters: entry.liters,
      price: entry.price,
      total: entry.total,
    };
  }

  /** Entry date as YYYY-MM-DD. */
  private serializeEntryDate(value: Date | string) {
    if (typeof value === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed.toISOString().slice(0, 10);
      }
    } else if (!Number.isNaN(value.getTime())) {
      return value.toISOString().slice(0, 10);
    }

    throw new Error('Milk entry has an invalid entry date');
  }

  /** Profile, settings, customers and today's message summary in one response. */
  async getBootstrapData(userId: string, dateStr?: string) {
    const [user, distributor, settings, customerList, todaySummary] =
      await Promise.all([
        this.userFor(userId),
        this.distributorFor(userId),
        this.settingsService.get(userId),
        this.list(userId),
        this.whatsappService.getDailySummary(userId, dateStr),
      ]);

    return {
      profile: {
        id: user.uid,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        dairyName: distributor.dairyName,
        phoneNumber: user.phoneNumber ?? '',
        name: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim(),
      },
      settings,
      customers: customerList,
      todaySummary,
    };
  }

  /** Bills for every customer for a month, with dues carried from earlier months. */
  async getMonthlyBillsSummary(
    userId: string,
    year: number,
    month: number,
    includeEntries = false,
  ) {
    const distributor = await this.distributorFor(userId);
    // Independent reads in one database round trip: customers, the month's entries (so the app can
    // prefetch every bill at once), past months pre-summed in SQL, and payments (one row per month;
    // the customer reference already carries its id, so no join is needed).
    const [
      customers,
      monthEntries,
      { entries: entriesMap, otherItems: otherItemsMap },
      allPayments,
    ] = await Promise.all([
      this.customers.find(
        { distributor },
        { orderBy: { uniqueNumber: 'ASC' } },
      ),
      includeEntries
        ? this.entries.find(
            {
              distributor,
              entryDate: {
                $gte: new Date(Date.UTC(year, month - 1, 1)),
                $lte: new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)),
              },
            },
            { orderBy: { entryDate: 'ASC' } },
          )
        : Promise.resolve([] as MilkEntry[]),
      this.ledgerEntriesByCustomer(distributor.did, year, month),
      this.payments
        .find({
          distributor,
          $or: [{ year: { $lt: year } }, { year, month: { $lte: month } }],
        })
        .catch(() => []),
    ]);
    customers.sort((a, b) => {
      const numA = Number.parseInt(
        String(a.uniqueNumber || '').replace(/\D/g, ''),
        10,
      );
      const numB = Number.parseInt(
        String(b.uniqueNumber || '').replace(/\D/g, ''),
        10,
      );
      if (Number.isInteger(numA) && Number.isInteger(numB)) {
        return numA - numB;
      }
      return (a.uniqueNumber || '').localeCompare(
        b.uniqueNumber || '',
        undefined,
        { numeric: true },
      );
    });

    const daysInTargetMonth = new Date(year, month, 0).getDate();

    const monthEntriesByCustomer = new Map<string, MilkEntry[]>();
    for (const e of monthEntries) {
      const cid = this.extractCustomerId(e.customer);
      if (!monthEntriesByCustomer.has(cid)) monthEntriesByCustomer.set(cid, []);
      monthEntriesByCustomer.get(cid)!.push(e);
    }

    const paymentsList = Array.isArray(allPayments) ? allPayments : [];

    const paymentsMap = new Map<
      string,
      Array<{
        year: number;
        month: number;
        receivedAmount: number;
        note?: string;
        receivedDate?: Date | string | null;
      }>
    >();
    for (const p of paymentsList) {
      const cid = this.extractCustomerId(p.customer);
      if (!paymentsMap.has(cid)) paymentsMap.set(cid, []);
      paymentsMap.get(cid)!.push({
        year: p.year,
        month: p.month,
        receivedAmount: Number(p.receivedAmount ?? 0),
        note: p.note ?? '',
        receivedDate: p.receivedDate,
      });
    }

    const items = customers.map((c) => {
      const defaultPrice = Number(c.price ?? 0);
      const cEntries = entriesMap.get(c.cid) ?? [];
      const cPayments = paymentsMap.get(c.cid) ?? [];

      const ledger = calculateCustomerLedger({
        entries: cEntries,
        payments: cPayments,
        targetYear: year,
        targetMonth: month,
        defaultPrice,
      });

      return {
        customerId: c.cid,
        name: c.name,
        phone: c.phoneNumber ?? '',
        number: String(c.uniqueNumber ?? '0'),
        defaultPrice,
        defaultLiters: Number(c.liters ?? 1.0),
        thisMonthLiters: ledger.totalQuantity,
        thisMonthBill: ledger.thisMonthBill,
        thisMonthPaid: ledger.thisMonthPaid,
        thisMonthDue: ledger.thisMonthDue,
        activeDays: ledger.activeDays,
        daysInMonth: daysInTargetMonth,
        grossPastDue: ledger.grossPastDue,
        grossPastAdvance: ledger.grossPastAdvance,
        pastMonthsDue: ledger.pastMonthsDue,
        pastMonthsAdvance: ledger.pastMonthsAdvance,
        pastMonthsBreakdown: ledger.pastMonthsBreakdown,
        netBalanceDue: ledger.netBalanceDue,
        netAdvance: ledger.netAdvance,
        advanceApplied: ledger.advanceApplied,
        payableBeforeAdvance: ledger.payableBeforeAdvance,
        paymentNote: ledger.paymentNote,
        paymentDate: ledger.paymentDate,
        hasPayment: ledger.hasPayment,
        ...this.otherItemsFields(ledger, otherItemsMap.get(c.cid) ?? []),
        ...(includeEntries
          ? {
              monthEntries: this.monthEntriesPayload(
                monthEntriesByCustomer.get(c.cid) ?? [],
                year,
                month,
              ),
            }
          : {}),
        customer: {
          id: c.cid,
          name: c.name,
          phoneNumber: c.phoneNumber ?? '',
          uniqueNumber: String(c.uniqueNumber ?? '0'),
          price: defaultPrice,
          liters: Number(c.liters ?? 1.0),
        },
      };
    });

    return items;
  }

  /** One customer's bill for a month, with previous dues and payments. */
  async getCustomerBillSummary(
    userId: string,
    customerId: string,
    year: number,
    month: number,
  ) {
    const customer = await this.customerFor(userId, customerId);
    const daysInTargetMonth = new Date(year, month, 0).getDate();
    const targetMonthEnd = new Date(
      Date.UTC(year, month - 1, daysInTargetMonth, 23, 59, 59, 999),
    );

    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    // Fast targeted query for this single customer instead of loading the entire dairy table
    const [entriesList, paymentsList, otherRows] = await Promise.all([
      this.entries.find({
        customer,
        entryDate: { $lte: targetMonthEnd },
      }),
      this.payments
        .find({
          customer,
          $or: [{ year: { $lt: year } }, { year, month: { $lte: month } }],
        })
        .catch(() => []),
      this.entries
        .getEntityManager()
        .getConnection()
        .execute<
          Array<{
            id: string;
            d: string;
            name: string;
            amount: string | number;
          }>
        >(
          `SELECT id, to_char(entry_date, 'YYYY-MM-DD') AS d, name, amount
           FROM other_item_entries WHERE cid = ? AND entry_date <= ? ORDER BY entry_date, created_at`,
          [
            customer.cid,
            `${monthKey}-${String(daysInTargetMonth).padStart(2, '0')}`,
          ],
        ),
    ]);

    const cEntries: RawMilkRecord[] = (entriesList || []).map((e) => ({
      entryDate: e.entryDate,
      liters: Number(e.liters ?? 0),
      price: Number(e.price ?? 0),
      total: e.total != null ? Number(e.total) : undefined,
    }));
    // Other items count toward each month's bill as liters=0 records
    for (const r of otherRows) {
      cEntries.push({
        entryDate: r.d,
        liters: 0,
        price: 0,
        total: Number(r.amount),
      });
    }
    const monthItems: OtherItem[] = otherRows
      .filter((r) => r.d.startsWith(monthKey))
      .map((r) => ({
        id: r.id,
        entryDate: r.d,
        name: r.name,
        amount: Number(r.amount),
      }));

    const cPayments = (paymentsList || []).map((p) => ({
      year: p.year,
      month: p.month,
      receivedAmount: Number(p.receivedAmount ?? 0),
      note: p.note ?? '',
      receivedDate: p.receivedDate,
    }));

    const defaultPrice = Number(customer.price ?? 0);
    const ledger = calculateCustomerLedger({
      entries: cEntries,
      payments: cPayments,
      targetYear: year,
      targetMonth: month,
      defaultPrice,
    });

    return {
      customerId: customer.cid,
      name: customer.name,
      phone: customer.phoneNumber ?? '',
      number: String(customer.uniqueNumber ?? '0'),
      defaultPrice,
      defaultLiters: Number(customer.liters ?? 1.0),
      thisMonthLiters: ledger.totalQuantity,
      thisMonthBill: ledger.thisMonthBill,
      thisMonthPaid: ledger.thisMonthPaid,
      thisMonthDue: ledger.thisMonthDue,
      activeDays: ledger.activeDays,
      daysInMonth: daysInTargetMonth,
      grossPastDue: ledger.grossPastDue,
      grossPastAdvance: ledger.grossPastAdvance,
      pastMonthsDue: ledger.pastMonthsDue,
      pastMonthsAdvance: ledger.pastMonthsAdvance,
      pastMonthsBreakdown: ledger.pastMonthsBreakdown,
      netBalanceDue: ledger.netBalanceDue,
      netAdvance: ledger.netAdvance,
      advanceApplied: ledger.advanceApplied,
      payableBeforeAdvance: ledger.payableBeforeAdvance,
      paymentNote: ledger.paymentNote,
      paymentDate: ledger.paymentDate,
      hasPayment: ledger.hasPayment,
      ...this.otherItemsFields(ledger, monthItems),
      customer: {
        id: customer.cid,
        name: customer.name,
        phoneNumber: customer.phoneNumber ?? '',
        uniqueNumber: String(customer.uniqueNumber ?? '0'),
        price: defaultPrice,
        liters: Number(customer.liters ?? 1.0),
      },
    };
  }

  /** Customer id from an entity, a reference or a plain id. */
  private extractCustomerId(customer: any): string {
    if (!customer) return '';
    if (typeof customer === 'string') return customer;
    if (customer.cid) return String(customer.cid);
    if (customer.id) return String(customer.id);
    if (typeof customer.unwrap === 'function') {
      const unwrapped = customer.unwrap();
      if (unwrapped?.cid) return String(unwrapped.cid);
      if (unwrapped?.id) return String(unwrapped.id);
    }
    return String(customer);
  }

  /** Payment as sent to the app. */
  private serializePayment(payment: PaymentEntry) {
    return {
      id: payment.pid,
      customerId: this.extractCustomerId(payment.customer),
      year: payment.year,
      month: payment.month,
      billAmount: Number(payment.billAmount),
      receivedAmount: Number(payment.receivedAmount),
      note: payment.note ?? '',
      receivedDate: payment.receivedDate
        ? payment.receivedDate instanceof Date
          ? payment.receivedDate.toISOString()
          : String(payment.receivedDate)
        : null,
      createdAt: payment.createdAt
        ? payment.createdAt instanceof Date
          ? payment.createdAt.toISOString()
          : String(payment.createdAt)
        : null,
      updatedAt: payment.updatedAt
        ? payment.updatedAt instanceof Date
          ? payment.updatedAt.toISOString()
          : String(payment.updatedAt)
        : null,
    };
  }
}
