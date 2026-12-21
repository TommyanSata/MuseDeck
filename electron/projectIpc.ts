import { projectDirectory } from './projectLaunch';
import { ipcMain } from 'electron';
import crypto from 'crypto';
import path from 'path';
import type { CliRunner } from './cliRunner';
import type { CliId, FmcStore } from './store';
import type { GroupOrgManager } from './groupOrgManager';
import type { CheckpointManager } from './checkpointManager';
import type {
  ProjectBrainDocKey,
  ProjectBrainManager,
  ProjectGovernance,
  ProjectTakeoverMode
} from './projectBrain';
import {
  inspectLocalProjectDirectory,
  readLocalCliSessionMessages,
  scanExternalProjectCandidates,
  scanLocalCliSessions
} from './sessionScanner';

export function registerProjectIpc(
  store: FmcStore,
  groupOrg: GroupOrgManager,
  checkpoints: CheckpointManager,
  broadcast: (channel: string, payload: unknown) => void,
  projectBrain?: ProjectBrainManager,
  runner?: CliRunner
) {
  const resolveProject = (projectId: string) => {
    const st = store.getState();
    const found = (st.projects || []).find((p) => p.id === projectId);
    if (found) return found;
    const grp = (st.orgGroups || []).find((g) => g.projectId === projectId || g.id === projectId);
    if (grp) {
      return { id: grp.projectId || projectId, name: grp.name, repoPath: grp.repoPath || '' };
    }
    return { id: projectId, name: '当前项目', repoPath: '' };
  };

  ipcMain.handle(
    'project:create',
    (
      _ev,
      input: { name: string; description?: string; repoPath?: string; createdBy?: 'user' | 'muse' }
    ) => {
      const proj = store.addProject({
        name: input.name,
        description: input.description,
        repoPath: projectDirectory(store.getState(), input.name, input.repoPath),
        createdBy: input.createdBy || 'user'
      });
      groupOrg?.syncProjectsAndMembers(true);
      broadcast('state:changed', store.getState());
      return proj;
    }
  );

  ipcMain.handle(
    'project:update',
    (
      _ev,
      id: string,
      patch: { name?: string; description?: string; repoPath?: string; allowedClis?: string[] | null }
    ) => {
      store.updateProject(id, patch);
      groupOrg?.syncProjectsAndMembers(true);
      const st = store.getState();
      broadcast('state:changed', st);
      return st;
    }
  );

  ipcMain.handle('project:delete', (_ev, id: string) => {
    store.deleteProject(id);
    groupOrg?.syncProjectsAndMembers(true);
    const st = store.getState();
    broadcast('state:changed', st);
    return st;
  });

  ipcMain.handle('sessions:scanLocal', (_ev, repoPath?: string) => {
    return scanLocalCliSessions(repoPath);
  });

  ipcMain.handle('project:scanExternalCandidates', () => {
    return scanExternalProjectCandidates();
  });

  ipcMain.handle('project:inspectDirectory', (_ev, repoPath: string) => {
    return inspectLocalProjectDirectory(repoPath);
  });

  ipcMain.handle(
    'project:previewSession',
    (_ev, params: { cliId: CliId; filePath: string; redact?: boolean }) => {
      const read = readLocalCliSessionMessages(params.cliId, params.filePath, {
        redact: params.redact !== false
      });
      const early = read.messages.slice(0, 4);
      const recent = read.messages.length > 8 ? read.messages.slice(-4) : read.messages.slice(4);
      return {
        meta: read.meta,
        totalMessages: read.totalMessages,
        redactedCount: read.redactedCount,
        earlyMessages: early,
        recentMessages: recent
      };
    }
  );

  ipcMain.handle(
    'project:onboardExternal',
    async (
      _ev,
      input: {
        projectName: string;
        repoPath: string;
        takeoverMode: ProjectTakeoverMode;
        redactSecrets?: boolean;
        notifyMuse?: boolean;
        extraMemberIds?: string[];
        departmentId?: string;
        sessions: Array<{
          cliId: string;
          externalSessionId: string;
          filePath: string;
          cwd: string;
          title: string;
          purpose?: string;
          isPrimary?: boolean;
        }>;
      }
    ) => {
      const res = await groupOrg.onboardExternalProject(input);
      const st = store.getState();
      broadcast('state:changed', st);
      return { ...res, state: st };
    }
  );

  ipcMain.handle('brain:get', (_ev, projectId: string) => {
    if (!projectBrain) return null;
    const proj = resolveProject(projectId);
    const running = runner ? runner.listRunningTasksForRepo(proj.repoPath) : [];
    return projectBrain.getSnapshot(proj, running);
  });

  ipcMain.handle('brain:updateDoc', (_ev, projectId: string, key: ProjectBrainDocKey, content: string) => {
    if (!projectBrain) return null;
    const proj = resolveProject(projectId);
    return projectBrain.updateDoc(proj, key, content);
  });

  ipcMain.handle(
    'brain:updateGovernance',
    (
      _ev,
      projectId: string,
      patch: Partial<
        Pick<
          ProjectGovernance,
          | 'takeoverMode'
          | 'leadMemberId'
          | 'leadDepartmentId'
          | 'redactSecretsOnImport'
          | 'autoSyncExternal'
          | 'requireWorktreeForParallel'
          | 'permissions'
        >
      >
    ) => {
      if (!projectBrain) return null;
      const proj = resolveProject(projectId);
      return projectBrain.updateGovernance(proj, patch);
    }
  );

  ipcMain.handle('brain:setPrimaryBinding', (_ev, projectId: string, bindingId: string, memberId?: string) => {
    if (!projectBrain) return null;
    projectBrain.setPrimaryBinding(projectId, bindingId, memberId);
    const proj = resolveProject(projectId);
    const running = runner ? runner.listRunningTasksForRepo(proj.repoPath) : [];
    return projectBrain.getSnapshot(proj, running);
  });

  ipcMain.handle('brain:removeBinding', (_ev, projectId: string, bindingId: string) => {
    if (!projectBrain) return null;
    projectBrain.removeBinding(projectId, bindingId);
    const proj = resolveProject(projectId);
    const running = runner ? runner.listRunningTasksForRepo(proj.repoPath) : [];
    return projectBrain.getSnapshot(proj, running);
  });

  ipcMain.handle('brain:detectExternalDelta', (_ev, projectId: string) => {
    if (!projectBrain) return null;
    const proj = resolveProject(projectId);
    return projectBrain.detectExternalDelta(proj);
  });

  ipcMain.handle(
    'brain:syncExternalDelta',
    (_ev, projectId: string, options?: { includeNewSessions?: boolean }) => {
      if (!projectBrain) return null;
      const proj = resolveProject(projectId);
      return projectBrain.syncExternalDelta(proj, options);
    }
  );

  ipcMain.handle(
    'brain:reviewTask',
    (
      _ev,
      projectId: string,
      reviewId: string,
      decision: 'accepted' | 'rejected',
      reviewedBy?: string,
      note?: string
    ) => {
      if (!projectBrain) return null;
      const proj = resolveProject(projectId);
      return projectBrain.reviewTaskRecord(proj, reviewId, decision, reviewedBy || '老板', note);
    }
  );

  ipcMain.handle(
    'brain:transferResponsibility',
    async (
      _ev,
      input: {
        groupId: string;
        fromMemberId: string;
        toMemberId: string;
        reason: string;
        taskPrompt?: string;
        autoDispatch?: boolean;
      }
    ) => {
      const res = await groupOrg.transferProjectResponsibility(input);
      const st = store.getState();
      broadcast('state:changed', st);
      return { ...res, state: st };
    }
  );

  ipcMain.handle('brain:exportMarkdown', (_ev, projectId: string, targetDir?: string) => {
    if (!projectBrain) return { ok: false, exportDir: '', fileCount: 0, error: '知识库未初始化' };
    const proj = resolveProject(projectId);
    return projectBrain.exportBrainToMarkdown(proj, targetDir);
  });

  ipcMain.handle(
    'sessions:importLocal',
    (
      _ev,
      items: Array<{
        cliId: CliId;
        externalSessionId: string;
        filePath: string;
        cwd: string;
        title: string;
      }>,
      targetProjectId?: string
    ) => {
      let importedCount = 0;
      for (const item of items || []) {
        const parsed = readLocalCliSessionMessages(item.cliId, item.filePath, { redact: true });
        if (!parsed.meta || parsed.messages.length === 0) continue;

        let projId = targetProjectId;
        if (!projId) {
          const existingByPath = item.cwd
            ? store
                .getState()
                .projects.find(
                  (p) =>
                    p.repoPath.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() ===
                    item.cwd.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
                )
            : undefined;
          if (existingByPath) {
            projId = existingByPath.id;
          } else if (item.cwd) {
            const created = store.addProject({
              name: path.basename(item.cwd) || parsed.meta.projectGuessName,
              description: `从本地 ${item.cliId} 历史会话自动归类导入`,
              repoPath: item.cwd,
              createdBy: 'user'
            });
            projId = created.id;
          } else {
            projId = store.getState().projects[0]?.id || 'proj-default';
          }
        }

        const already = (store.getState().sessions || []).find(
          (s) => s.projectId === projId && s.externalSessionId === item.externalSessionId
        );
        if (already) continue;

        const now = new Date().toISOString();
        const sessionId = `sess-${crypto.randomBytes(4).toString('hex')}`;
        store.update((s) => {
          if (!Array.isArray(s.sessions)) s.sessions = [];
          s.sessions.unshift({
            id: sessionId,
            projectId: projId!,
            cliId: item.cliId,
            title: item.title || parsed.meta!.title,
            externalSessionId: item.externalSessionId,
            source: 'imported',
            createdAt: parsed.messages[0]?.timestamp || now,
            updatedAt: parsed.meta!.updatedAt || now
          });
        });

        for (const msg of parsed.messages.slice(-40)) {
          store.addMessage({
            projectId: projId!,
            sessionId,
            source: msg.role === 'user' ? 'user' : 'cli',
            agentId: item.cliId,
            role: msg.role === 'user' ? 'directive' : 'output',
            title: msg.role === 'user' ? '本地历史提问（已导入）' : `${item.cliId} 历史回复`,
            content: msg.content,
            status: 'done'
          });
        }
        importedCount += 1;
      }
      groupOrg?.syncProjectsAndMembers(true);
      const st = store.getState();
      broadcast('state:changed', st);
      return { state: st, importedCount };
    }
  );

  ipcMain.handle('sessions:create', (_ev, projectId: string, cliId: CliId, title?: string) => {
    const now = new Date().toISOString();
    const session = {
      id: `sess-${crypto.randomBytes(4).toString('hex')}`,
      projectId,
      cliId,
      title: (title || '').trim() || `新对话 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`,
      source: 'local' as const,
      createdAt: now,
      updatedAt: now
    };
    const st = store.update((s) => {
      if (!Array.isArray(s.sessions)) s.sessions = [];
      s.sessions.unshift(session);
    });
    broadcast('state:changed', st);
    return { state: st, session };
  });

  ipcMain.handle('checkpoint:list', (_ev, filter?: { projectId?: string; agentId?: string }) =>
    checkpoints ? checkpoints.listCheckpoints(filter) : []
  );
  ipcMain.handle(
    'checkpoint:diff',
    async (_ev, params: { cwd?: string; mode: 'turn' | 'uncommitted' | 'branch'; taskId?: string }) =>
      checkpoints
        ? checkpoints.getDiff(params)
        : { ok: false, files: [], summary: '', error: 'Checkpoint manager not initialized' }
  );
  ipcMain.handle('checkpoint:revert', async (_ev, taskId: string) =>
    checkpoints ? checkpoints.revertCheckpoint(taskId) : { ok: false, message: 'Checkpoint manager not initialized' }
  );
}
