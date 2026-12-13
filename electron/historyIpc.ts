import { dialog, ipcMain } from 'electron';
import type { FmcStore } from './store';

export function registerHistoryIpc(store: FmcStore) {
  ipcMain.handle('history:page', (_event, id: string, before?: number) => store.historyPage(id, before));
  ipcMain.handle('history:export', async (_event, id: string) => {
    const project = store.getState().projects.find(p => p.id === id);
    if (!project) return '项目不存在';
    const selected = await dialog.showSaveDialog({
      title: '导出项目聚合消息到新文件',
      defaultPath: 'MuseDeck-' + Date.now() + '.jsonl',
      filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }]
    });
    if (!selected.filePath || selected.canceled) return '';
    try {
      await store.exportHistory(id, selected.filePath);
      return '项目聚合消息已导出';
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EEXIST'
        ? '请选择新文件名，已有文件未被覆盖' : '导出失败，文件可能不完整。' + String(error);
    }
  });
}
