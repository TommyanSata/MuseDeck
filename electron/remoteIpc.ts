import { ipcMain } from 'electron';
import type { FmcStore } from './store';
import type { ControlServer } from './controlServer';
import type { TunnelManager } from './tunnelManager';

export function registerRemoteIpc(store: FmcStore, controlServer: ControlServer,
  tunnel: TunnelManager, broadcast: (channel: string, payload: unknown) => void) {
  ipcMain.handle('mobile:getPairingInfo', async (_ev, options?: { regenerate?: boolean }) => {
    if (!controlServer?.mobileHub) {
      return {
        ok: false,
        code: '',
        pin: '',
        expiresAt: '',
        publicUrl: '',
        lanUrl: '',
        lanIps: [],
        allowLanAccess: false,
        primaryPairUrl: '',
        lanPairUrl: '',
        qrSvgDataUrl: '',
        lanQrSvgDataUrl: '',
        onlineClients: 0,
        pairedDevices: []
      };
    }
    return controlServer.mobileHub.getPairingInfo(options);
  });

  ipcMain.handle(
    'mobile:updateConfig',
    (
      _ev,
      patch: {
        preferredMode?: import('./store').MobileAccessMode;
        enabled?: boolean;
        customPasscode?: string;
      }
    ) => {
      const st = store.update((s) => {
        if (!s.mobile) {
          s.mobile = { preferredMode: 'mobile_web', enabled: true, pairedDevices: [] };
        }
        if (patch.preferredMode) s.mobile.preferredMode = patch.preferredMode;
        if (patch.enabled !== undefined) s.mobile.enabled = Boolean(patch.enabled);
        if (patch.customPasscode !== undefined) {
          s.mobile.customPasscode = String(patch.customPasscode || '').trim().slice(0, 32);
        }
      });
      controlServer?.mobileHub.refreshAccess();
      broadcast('state:changed', st);
      return st;
    }
  );

  ipcMain.handle('mobile:revokeDevice', (_ev, deviceId: string) => {
    controlServer?.mobileHub.disconnectDevice(deviceId);
    const st = store.update((s) => {
      if (!s.mobile) return;
      s.mobile.pairedDevices = (s.mobile.pairedDevices || []).filter((d) => d.id !== deviceId);
    });
    broadcast('state:changed', st);
    return st;
  });

  const formatGuestInfo = (rec: { token: string; groupId: string; groupName: string; createdAt: string; expiresAt: string }) => {
    const st = store.getState();
    const port = st.controlApi.port || 18787;
    const base = (tunnel?.getStatus().url || st.controlApi.tunnelUrl || '').trim().replace(/\/+$/, '');
    const localUrl = `http://127.0.0.1:${port}/g/${encodeURIComponent(rec.token)}`;
    const url = base ? `${base}/g/${encodeURIComponent(rec.token)}` : localUrl;
    return { ...rec, url, localUrl };
  };

  ipcMain.handle('guest:createLink', (_ev, groupId: string) => {
    const rec = controlServer.guestShare.createLink(store, groupId);
    return formatGuestInfo(rec);
  });
  ipcMain.handle('guest:getLink', (_ev, groupId: string) => {
    const rec = controlServer.guestShare.getForGroup(groupId);
    return rec ? formatGuestInfo(rec) : null;
  });
  ipcMain.handle('guest:revokeLink', (_ev, groupId: string) => {
    return controlServer.guestShare.revokeForGroup(groupId) > 0;
  });
}
