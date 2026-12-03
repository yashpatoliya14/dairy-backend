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

@Injectable()
export class AppService {
  private readonly logger = new Logger(AppService.name);
  private versionConfig: AppVersionInfo;

  constructor(private readonly configService?: ConfigService) {
    // The dev server (APP_ENV=development in its .env, or Render) serves the dev-server APK.
    const isDev =
      this.configService?.get<string>('APP_ENV') === 'development' || this.configService?.get<string>('RENDER') === 'true';
    this.versionConfig = {
      latestVersion:
        this.configService?.get<string>('APP_LATEST_VERSION') ?? '1.1.23',
      buildNumber: Number(
        this.configService?.get<string>('APP_BUILD_NUMBER') ?? 85,
      ),
      minSupportedVersion:
        this.configService?.get<string>('APP_MIN_SUPPORTED_VERSION') ?? '1.1.23',
      forceUpdate:
        this.configService?.get<string>('APP_FORCE_UPDATE') === 'false'
          ? false
          : true,
      title:
        this.configService?.get<string>('APP_UPDATE_TITLE') ??
        'DairyDesk v1.1.23 Update Available! 🚀',
      releaseNotes:
        this.configService?.get<string>('APP_RELEASE_NOTES') ??
        '• Upgrading your plan (or going monthly to yearly) takes off the unused part of your current plan\n' +
          '• Messages tab opens instantly with your last list\n' +
          '• Plan renewal date is now always your purchase date + 1 month (or + 1 year)\n' +
          '• Clear "please wait" screen while your payment is confirmed\n' +
          '• New animated "Plan activated" screen after payment\n' +
          '• Clearer plan payment bar: bigger price, monthly cost, your savings and messages per month\n' +
          '• Daily WhatsApp message uses the new template, in your app language\n' +
          '• Starter plan is now ₹149/month (₹135/month on yearly)\n' +
          '• Other items are named "Other" by default: just enter the price, or tap the name to change it\n' +
          '• Milk + / - buttons now change by 0.50 L\n' +
          '• Fixed: plan renewal date could jump years ahead after switching plans\n' +
          '• Payment QR now fills its box on the milk card PDF\n' +
          '• Bill screen: the calendar now shows all 12 months to pick from\n' +
          '• Home screen message count now includes weekly and monthly bills\n' +
          '• 4 daily reminders by default: morning delivery, afternoon bill check, evening delivery, night messages\n' +
          '• After sending a bill on WhatsApp the screen closes and shows a short confirmation\n' +
          '• Send a monthly or weekly bill to one customer even without daily messages in your plan\n' +
          '• Bills not in your plan are clearly shown as locked\n' +
          '• Add customer: type a name to pick from your phone contacts; name and mobile number fill in automatically\n' +
          '• New, cleaner Choose a plan screen\n' +
          '• Custom plan is for 301 customers or more, with quick picks (400, 500, 750, 1000)\n' +
          '• Send to all customers at once: choose Daily, Weekly, Bi-weekly or Monthly bills (as your plan allows)\n' +
          '• Bills not in your plan show an Upgrade option that opens Choose a plan\n' +
          '• Fixed: Change plan / Choose a plan opened a blank white page\n' +
          '• New plans: Starter, Standard and Custom. Choose and pay inside the app (Settings > Choose a plan)\n' +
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
          '• Release APK: DairyDesk_v1.1.23_Update.apk',
      downloadUrl:
        this.configService?.get<string>('APP_DOWNLOAD_URL') ??
        `https://raw.githubusercontent.com/yashpatoliya14/dairy/apk-releases/DairyDesk_v1.1.23_${isDev ? 'Dev' : 'Update'}.apk`,
      apkSize: this.configService?.get<string>('APP_APK_SIZE') ?? (isDev ? '69.7 MB' : '69.0 MB'),
      publishedAt: new Date().toISOString(),
    };
  }

  getHello(): string {
    return 'Dairy Desk API is running!';
  }

  checkVersion(
    clientVersion?: string,
    clientBuild?: number,
  ): AppVersionCheckResult {
    const isVersionOutdated = clientVersion
      ? this.compareVersions(this.versionConfig.latestVersion, clientVersion) > 0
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
