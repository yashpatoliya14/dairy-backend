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
    it('detects update available when client version is older than latest', () => {
      const res = appController.getAppVersion('1.1.4', '66');
      expect(res.isUpdateAvailable).toBe(true);
      expect(res.mustForceUpdate).toBe(true);
      expect(res.latestVersion).toBe('1.1.19');
      expect(res.downloadUrl).toContain('DairyDesk_v1.1.19_Update.apk');
    });

    it('returns isUpdateAvailable false when client is on latest version', () => {
      const res = appController.getAppVersion('1.1.19', '81');
      expect(res.isUpdateAvailable).toBe(false);
      expect(res.mustForceUpdate).toBe(false);
    });

  });
});
