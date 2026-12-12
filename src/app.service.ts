// Mobile app version info: which version is latest and whether updating is forced.
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface AppVersionInfo {
  latestVersion: string;
  buildNumber: number;
  minSupportedVersion: string;
  forceUpdate: boolean;
  title: string;
  releaseNotes: string;
  downloadUrl: string;
  apkSize: string;
  publishedAt: string;
}

export interface AppVersionCheckResult extends AppVersionInfo {
  isUpdateAvailable: boolean;
  mustForceUpdate: boolean;
  currentClientVersion?: string;
  currentClientBuildNumber?: number;
}

/** Newest Dev (test) build, offered by the dev server: DairyDesk_v<version>_Dev.apk in apk-releases. */
const DEV = {
  version: '1.1.45',
  build: 107,
  apk: 'DairyDesk_v1.1.45_Dev.apk',
  size: '71.4 MB',
};

/** What's new in the newest Dev (test) build, shown by the dev server's update screen. */
const DEV_NOTES =
  '• Every screen shows the Dairy Desk logo with the page name in the header (Customers now says Customers)\n' +
  '• Profile: Delete account. Your data is kept: sign in again any time and the account is active again\n' +
  '• Login: Dairy Desk logo, and a new Continue with Google button with the Google logo and its own loading spinner\n' +
  '• Back on Customers, Messages or Settings goes to Home first; Back on Home asks to exit\n' +
  '• Customer details: Delete customer is below WhatsApp Message (no longer in the header)\n' +
  '• Settings: WhatsApp app choice and the build number removed\n' +
  '• Choose a plan: "Current plan" shows only on the period you bought (a monthly plan is no longer marked on Yearly)\n' +
  '• New plan cards: plan icon, clear price panel with the yearly saving, and a highlighted ring on the plan you pick\n' +
  '• Home: new header with the Dairy Desk logo and a good morning / afternoon / evening greeting\n' +
  '• Voice entry: tap the mic to speak, tap again to stop. It listens once per tap, so no repeated beeps\n' +
  '• Customers: "+ Entry" is on the left of every card, a smaller Add customer button, and a new quick menu (⋮)\n' +
  '• Settings: new "Need more messages?" page to buy extra WhatsApp messages. Payment QR now follows your language\n' +
  '• Choose a plan: cleaner page with less text\n' +
  '• Bottom bar names fit on one line on small phones and with large text\n' +
  '• Faster: the app opens quicker and switching between tabs is smoother\n' +
  '• Customers list scrolls more smoothly and search shows results faster\n' +
  '• Messages tab loads when you first open it\n' +
  '• Short notices (saved, deleted, errors) have a new look and show above open windows\n' +
  '• Changing the language updates every tab straight away. The login screen always shows the language button\n' +
  '• Bigger search bars on Customers and Messages\n' +
  '• Messages: the Select all bar shows only after you tap Select, with a cleaner look and "selected" count\n' +
  '• Continue with Google: your account is made only when you finish the setup page. Going back makes no account\n' +
  '• An email account can also use Continue with Google. A Google account that tries a password is told to tap Continue with Google\n' +
  '• New accounts first set the default milk (liters) and price for 1 liter\n' +
  '• Voice entry: one mic for English, Hindi and Gujarati. Say a customer name or number ("10"), pick the customer, then Default entry or Edit. Nothing saves by itself, and the mic no longer stops and starts again\n' +
  '• Buttons like Entry and Add customer open every time you tap them\n' +
  '• Customers: tap a customer to add milk, Details button for the rest, Add customer button at the top (no longer covers the last customer)\n' +
  '• Mobile number is optional for customers. WhatsApp sending skips customers without one\n' +
  '• New entries, payments and customers show on every screen right away, no pull to refresh\n' +
  '• Open in WhatsApp: choose WhatsApp or WhatsApp Business once, for text and PDF\n' +
  '• Send bill: the send buttons stay visible at the bottom\n' +
  '• Plans: buying the plan you already have is a renewal at full price, starting when your current plan ends\n' +
  '• Bulk add from card photos: photos that are not milk cards are rejected, unclear cards are marked Check\n' +
  '• Home does not scroll when everything fits. Shorter bottom bar names\n' +
  '• After Continue with Google: one page to check your name and add your dairy name and mobile number\n' +
  '• Continue with Google: sign in with one tap on the login screen, no email code needed. First time? It creates your account and dairy\n' +
  '• Clearer WhatsApp messages: "sent" or "not sent" with the reason (no internet, wrong mobile number, number not on WhatsApp)\n' +
  '• If this update does not install: check no entries are waiting to sync, then uninstall Dairy Desk Dev and install it again (this version uses the final Dairy Desk signing key)\n' +
  '• Bulk add from card photos reads Hindi and Gujarati names better (joined letters like ક્ષ, श्र), and sideways photos\n' +
  '• Bulk add accepts Gujarati and Hindi digits in mobile number, liters and price\n' +
  '• Extra messages no longer end with the month: unused messages carry over\n' +
  '• Your plan shows WhatsApp messages used and messages left\n' +
  '• Payment history: Settings > your plan > Payment history shows every plan and message purchase, with the payment ID for support\n' +
  '• Security: entries saved offline stay with your account when someone else signs in on the phone; login data is not copied to phone backups\n' +
  '• Back button asks before closing the app; screens refresh when you come back to the app\n' +
  '• Same look for buttons, dialogs and headers everywhere; easier typing (Next / Done keys)\n' +
  '• Play Store fixes: smaller, protected app code; full-screen display on Android 15; tablets can rotate\n' +
  '• Payment QR is now saved to your account: it stays when you change phone, and another account never sees it. Please add your QR again once in Settings > Payment QR\n' +
  '• Plans show the full price: monthly, or yearly with 10% off\n' +
  '• Simpler payment bar: just Pay now\n' +
  '• New look for your plan in Settings\n' +
  '• Free trial: the Starter plan free for 30 days (100 customers, 100 messages)\n' +
  '• Smoother Choose a plan screen with animated prices and cards\n' +
  '• New plans: Starter ₹99 (100 customers, 100 messages), Standard ₹199 (200, 200), Custom 300 customers ₹299, 400 ₹399...\n' +
  '• Send any message (daily, weekly, bi-weekly, monthly) on every plan\n' +
  '• Buy extra messages at ₹0.25 each when you need more\n' +
  '• 10% off on yearly plans\n' +
  '• Upgrading your plan (or going monthly to yearly) takes off the unused part of your current plan\n' +
  '• Messages tab opens instantly with your last list\n' +
  '• Plan renewal date is now always your purchase date + 1 month (or + 1 year)\n' +
  '• Clear "please wait" screen while your payment is confirmed\n' +
  '• New animated "Plan activated" screen after payment\n' +
  '• Clearer plan payment bar: bigger price, monthly cost, your savings and messages per month\n' +
  '• Daily WhatsApp message uses the new template, in your app language\n' +
  '• Other items are named "Other" by default: just enter the price, or tap the name to change it\n' +
  '• Milk + / - buttons now change by 0.50 L\n' +
  '• Fixed: plan renewal date could jump years ahead after switching plans\n' +
  '• Payment QR now fills its box on the milk card PDF\n' +
  '• Bill screen: the calendar now shows all 12 months to pick from\n' +
  '• Home screen message count now includes weekly and monthly bills\n' +
  '• 4 daily reminders by default: morning delivery, afternoon bill check, evening delivery, night messages\n' +
  '• After sending a bill on WhatsApp the screen closes and shows a short confirmation\n' +
  '• Add customer: type a name to pick from your phone contacts; name and mobile number fill in automatically\n' +
  '• New, cleaner Choose a plan screen\n' +
  '• Send to all customers at once: choose Daily, Weekly, Bi-weekly or Monthly bills\n' +
  '• Fixed: Change plan / Choose a plan opened a blank white page\n' +
  '• New look for your plan in Settings: price, renewal date, trial days left and messages left this month\n' +
  '• Plans screen opens on your current plan and shows the full price and savings before you pay\n' +
  '• Plan screens now in Hindi and Gujarati\n' +
  '• Your plan turns on even if the app closes right after paying\n' +
  '• WhatsApp bills in English, Hindi and Gujarati, with weekly and bi-weekly bills\n' +
  '• New milk card PDF, like the paper card, with your payment QR (Settings > Payment QR)\n' +
  '• Milk entries save instantly, even without internet\n' +
  '• Every entry is kept on the phone and sent automatically until the server has it\n' +
  '• A retry never adds milk twice\n' +
  '• A badge on the home screen shows entries still waiting to sync\n' +
  '• No popup after saving, so the next entry can start right away\n' +
  '• Saving an entry now gives a short vibration and a green tick\n' +
  '• If an entry is not saved (or there is no internet), the phone buzzes twice\n' +
  '• Future updates download inside the app\n' +
  '• Release APK: DairyDesk_v1.1.45_Dev.apk';

/** App version and update info for the mobile app. */
@Injectable()
export class AppService {
  private readonly logger = new Logger(AppService.name);
  private versionConfig: AppVersionInfo;

  /**
   * What the LIVE server offers. Only a release built with the live signing key can install over the
   * Play Store / live app, so this stays on the last such release until the next one is published to
   * apk-releases as DairyDesk_v<version>_Update.apk. The dev server offers the newest Dev build below.
   */
  static readonly LIVE = {
    version: '1.1.16',
    build: 78,
    apk: 'DairyDesk_v1.1.16_Update.apk',
    size: '69.0 MB',
    notes:
      '• Cleaner Choose a plan screen; Custom plans now start at 301 customers\n' +
      '• New plans: Starter, Standard and Custom. Choose and pay inside the app (Settings > Choose a plan)\n' +
      '• New look for your plan in Settings: price, renewal date, trial days left and messages left this month\n' +
      '• Plans screen opens on your current plan and shows the full price and savings before you pay\n' +
      '• Plan screens now in Hindi and Gujarati\n' +
      '• Renew early and keep your remaining days; switching plans carries unused days over\n' +
      '• Your plan turns on even if the app closes right after paying\n' +
      '• WhatsApp bills in English, Hindi and Gujarati, with weekly and bi-weekly bills\n' +
      '• New milk card PDF, like the paper card, with your payment QR (Settings > Payment QR)\n' +
      '• Milk entries save instantly, even without internet\n' +
      '• Every entry is kept on the phone and sent automatically until the server has it\n' +
      '• A retry never adds milk twice\n' +
      '• A badge on the home screen shows entries still waiting to sync\n' +
      '• No popup after saving, so the next entry can start right away\n' +
      '• Saving an entry now gives a short vibration and a green tick\n' +
      '• If an entry is not saved (or there is no internet), the phone buzzes twice\n' +
      '• Future updates download inside the app\n' +
      '• Release APK: DairyDesk_v1.1.16_Update.apk',
  };

  constructor(private readonly configService?: ConfigService) {
    // The dev server (APP_ENV=development in its .env, or Render) serves the dev-server APK.
    const isDev =
      this.configService?.get<string>('APP_ENV') === 'development' ||
      this.configService?.get<string>('RENDER') === 'true';
    const live = AppService.LIVE;
    this.versionConfig = {
      latestVersion:
        this.configService?.get<string>('APP_LATEST_VERSION') ??
        (isDev ? DEV.version : live.version),
      buildNumber: Number(
        this.configService?.get<string>('APP_BUILD_NUMBER') ??
          (isDev ? DEV.build : live.build),
      ),
      minSupportedVersion:
        this.configService?.get<string>('APP_MIN_SUPPORTED_VERSION') ??
        (isDev ? DEV.version : live.version),
      forceUpdate:
        this.configService?.get<string>('APP_FORCE_UPDATE') === 'false'
          ? false
          : true,
      title:
        this.configService?.get<string>('APP_UPDATE_TITLE') ??
        `DairyDesk v${isDev ? DEV.version : live.version} Update Available! 🚀`,
      releaseNotes:
        this.configService?.get<string>('APP_RELEASE_NOTES') ??
        (isDev ? DEV_NOTES : live.notes),
      downloadUrl:
        this.configService?.get<string>('APP_DOWNLOAD_URL') ??
        `https://raw.githubusercontent.com/yashpatoliya14/dairy/apk-releases/${isDev ? DEV.apk : live.apk}`,
      apkSize:
        this.configService?.get<string>('APP_APK_SIZE') ??
        (isDev ? DEV.size : live.size),
      publishedAt: new Date().toISOString(),
    };
  }

  /** Health check text. */
  getHello(): string {
    return 'Dairy Desk API is running!';
  }

  /** Compares the app's version with the latest one and says if an update is needed or forced. */
  checkVersion(
    clientVersion?: string,
    clientBuild?: number,
  ): AppVersionCheckResult {
    const isVersionOutdated = clientVersion
      ? this.compareVersions(this.versionConfig.latestVersion, clientVersion) >
        0
      : false;
    const isBuildOutdated =
      clientBuild !== undefined
        ? this.versionConfig.buildNumber > clientBuild
        : false;

    const isUpdateAvailable = isVersionOutdated || isBuildOutdated;

    let mustForceUpdate = false;
    if (isUpdateAvailable) {
      if (this.versionConfig.forceUpdate) {
        mustForceUpdate = true;
      } else if (clientVersion) {
        mustForceUpdate =
          this.compareVersions(
            this.versionConfig.minSupportedVersion,
            clientVersion,
          ) > 0;
      }
    }

    return {
      ...this.versionConfig,
      isUpdateAvailable,
      mustForceUpdate,
      currentClientVersion: clientVersion,
      currentClientBuildNumber: clientBuild,
    };
  }

  /** First release APK found on this server's disk, or null. */
  findLocalApkPath(): string | null {
    const candidatePaths = [
      path.resolve(process.cwd(), 'release', 'app-release.apk'),
      path.resolve(process.cwd(), 'public', 'app-release.apk'),
      path.resolve(process.cwd(), 'uploads', 'app-release.apk'),
      path.resolve(process.cwd(), '..', 'dairy', 'release', 'app-release.apk'),
      path.resolve(
        process.cwd(),
        '..',
        'dairy',
        'build',
        'app',
        'outputs',
        'flutter-apk',
        'app-release.apk',
      ),
    ];

    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        return p;
      }
    }
    return null;
  }

  /** Compares "1.2.3" style versions: positive if v1 is newer. */
  private compareVersions(v1: string, v2: string): number {
    const parts1 = v1.split('.').map((p) => parseInt(p, 10) || 0);
    const parts2 = v2.split('.').map((p) => parseInt(p, 10) || 0);
    const len = Math.max(parts1.length, parts2.length);

    for (let i = 0; i < len; i++) {
      const a = parts1[i] ?? 0;
      const b = parts2[i] ?? 0;
      if (a > b) return 1;
      if (a < b) return -1;
    }
    return 0;
  }
}
