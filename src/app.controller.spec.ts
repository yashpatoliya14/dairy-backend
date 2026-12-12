import { describe, it, expect, beforeEach } from 'vitest';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

describe('AppController', () => {
  let appController: AppController;
  let appService: AppService;

  beforeEach(() => {
    appService = new AppService();
    appController = new AppController(appService);
  });

  describe('root', () => {
    it('should return API status', () => {
      expect(appController.getHello()).toContain('Dairy Desk API');
    });
  });

  describe('version check', () => {
    // Live server: only the last release signed with the live key, so live phones never get a
    // forced update they cannot install.
    it('live server offers the last signed live release', () => {
      const res = appController.getAppVersion('1.1.4', '66');
      expect(res.isUpdateAvailable).toBe(true);
      expect(res.latestVersion).toBe(AppService.LIVE.version);
      expect(res.downloadUrl).toContain(AppService.LIVE.apk);
      expect(res.downloadUrl).toContain('_Update.apk');
      const current = appController.getAppVersion(
        AppService.LIVE.version,
        String(AppService.LIVE.build),
      );
      expect(current.isUpdateAvailable).toBe(false);
      // A newer Play Store build is never told to "update" to the older live APK.
      expect(
        appController.getAppVersion('1.1.29', '91').isUpdateAvailable,
      ).toBe(false);
    });

    it('dev server offers the newest Dev build', () => {
      const config = {
        get: (k: string) => (k === 'APP_ENV' ? 'development' : undefined),
      };
      const dev = new AppController(new AppService(config as any));
      const res = dev.getAppVersion('1.1.30', '92');
      expect(res.isUpdateAvailable).toBe(true);
      expect(res.mustForceUpdate).toBe(true);
      expect(res.latestVersion).toBe('1.1.42');
      expect(res.downloadUrl).toContain('DairyDesk_v1.1.42_Dev.apk');
      expect(dev.getAppVersion('1.1.42', '104').isUpdateAvailable).toBe(false);
    });
  });
});
