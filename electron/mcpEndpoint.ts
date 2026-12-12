import http from 'http';
import { CheckpointManager } from './checkpointManager';
import { scanLocalClis } from './cliScanner';
import { formatOrgMemberName, GroupOrgManager, ORG_USER_ID } from './groupOrgManager';
import { FmcStore } from './store';

export interface McpDeps {
  store: FmcStore;
  groupOrg?: GroupOrgManager;
  checkpoints?: CheckpointManager;
}

const MCP_TOOLS = [
  {
    name: 'musedeck_list_groups',
    description: '列出 MuseDeck 中的所有项目群（含公司大群）、部门群及活跃私聊',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['project', 'department', 'member_dm'], description: '可选筛选类型' }
      }
    }
  },
  {
    name: 'musedeck_list_members',
    description: '列出所有组织成员/CLI 员工及其当前空闲/繁忙状态、绑定模型、所属部门与职责',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'musedeck_list_clis',
    description: '扫描并列出本机所有已安装/已启用的 CLI 引擎及默认模型（含自定义 ACP 引擎与 Muse Code）',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'musedeck_read_group_messages',
    description: '读取指定项目群、部门群或私聊中的最近消息记录',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: '群聊 ID（可通过 musedeck_list_groups 获取）' },
        limit: { type: 'number', description: '返回条数，默认 30，最多 100' }
      },
      required: ['groupId']
    }
  },
  {
    name: 'musedeck_list_shared_files',
    description: '列出指定群聊下的零丢失共享文件（交接报告 / Markdown / 交互空间 / 产出文件）',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: '可选群聊 ID，不填返回全部最近共享文件' }
      }
    }
  },
  {
    name: 'musedeck_read_shared_file',
    description: '读取某个群共享文件的完整内容',
    inputSchema: {
      type: 'object',
      properties: {
        fileId: { type: 'string', description: '群共享文件 ID' }
      },
      required: ['fileId']
    }
  },
  {
    name: 'musedeck_send_group_message',
    description: '以老板身份在指定项目群、部门群或私聊中发送消息（支持 @成员 直接派单）',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: '目标群聊 ID' },
        content: { type: 'string', description: '消息内容，含 @成员名 可直接指派对应员工或部门主管' }
      },
      required: ['groupId', 'content']
    }
  },
  {
    name: 'musedeck_dispatch_member',
    description: '在指定群聊中直接向某位 CLI 员工或部门主管派发任务（自动携带群共享文件与跨 Agent 便携上下文）',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: { type: 'string', description: '所在群聊 ID（默认 ogrp-proj-default 公司大群）' },
        memberId: { type: 'string', description: '目标成员 ID（通过 musedeck_list_members 获取）' },
        prompt: { type: 'string', description: '完整任务指令' }
      },
      required: ['memberId', 'prompt']
    }
  },
  {
    name: 'musedeck_list_checkpoints',
    description: '查看本机各 CLI 回合自动拍摄的隐藏 Git Ref 快照与变更统计',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '可选项目 ID' },
        agentId: { type: 'string', description: '可选 CLI 引擎 ID' }
      }
    }
  }
];

function jsonRpcResponse(res: http.ServerResponse, id: unknown, result: unknown): void {
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
  });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result }));
}

function jsonRpcError(res: http.ServerResponse, id: unknown, code: number, message: string): void {
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
  });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }));
}

/**
 * Standard Streamable HTTP MCP Server endpoint (`POST /mcp`) inspired by T3 Code's outside-agents MCP control plane.
 * Allows external Claude Code, Codex, ChatGPT, or Antigravity clients to inspect and orchestrate MuseDeck!
 */
export async function handleMcpRequest(
  body: Record<string, unknown>,
  res: http.ServerResponse,
  deps: McpDeps
): Promise<void> {
  const id = body.id;
  const method = String(body.method || '');
  const params = (body.params || {}) as Record<string, unknown>;

  if (method === 'initialize') {
    jsonRpcResponse(res, id, {
      protocolVersion: '2025-03-26',
      capabilities: {
        tools: { listChanged: false }
      },
      serverInfo: {
        name: 'MuseDeck MCP Control Plane',
        version: '1.1.0'
      }
    });
    return;
  }

  if (method === 'notifications/initialized' || method === 'ping') {
    jsonRpcResponse(res, id, {});
    return;
  }

  if (method === 'tools/list') {
    jsonRpcResponse(res, id, { tools: MCP_TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const toolName = String(params.name || '');
    const args = (params.arguments || {}) as Record<string, unknown>;
    const st = deps.store.getState();

    const okText = (data: unknown) =>
      jsonRpcResponse(res, id, {
        content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
        isError: false
      });

    try {
      switch (toolName) {
        case 'musedeck_list_groups': {
          const kind = typeof args.kind === 'string' ? args.kind : '';
          const groups = (st.orgGroups || [])
            .filter((g) => !kind || g.kind === kind)
            .map((g) => ({
              id: g.id,
              kind: g.kind,
              name: g.name,
              projectId: g.projectId,
              departmentId: g.departmentId,
              repoPath: g.repoPath,
              memberCount: g.memberIds.length,
              status: g.status,
              lastMessagePreview: g.lastMessagePreview,
              lastMessageAt: g.lastMessageAt
            }));
          okText({ groups });
          return;
        }
        case 'musedeck_list_members': {
          const members = (st.orgMembers || []).map((m) => ({
            id: m.id,
            kind: m.kind,
            displayName: formatOrgMemberName(m),
            nickname: m.nickname,
            cliId: m.cliId,
            model: m.model,
            departmentId: m.departmentId,
            isDepartmentLead: Boolean(m.isDepartmentLead),
            status: m.status,
            currentTaskSummary: m.currentTaskSummary,
            persona: m.persona
          }));
          okText({ members });
          return;
        }
        case 'musedeck_list_clis': {
          const clis = await scanLocalClis(st);
          okText({
            clis: clis.map((c) => ({
              id: c.id,
              name: c.name,
              installed: c.installed,
              enabled: c.config.enabled,
              defaultModel: c.config.defaultModel,
              models: c.models,
              version: c.version
            }))
          });
          return;
        }
        case 'musedeck_read_group_messages': {
          const groupId = String(args.groupId || '');
          const limit = Math.max(1, Math.min(100, Number(args.limit) || 30));
          const msgs = (st.orgMessages || []).filter((m) => m.groupId === groupId).slice(-limit);
          okText({ groupId, count: msgs.length, messages: msgs });
          return;
        }
        case 'musedeck_list_shared_files': {
          const groupId = typeof args.groupId === 'string' ? args.groupId : '';
          const files = (st.orgSharedFiles || [])
            .filter((f) => !groupId || f.groupId === groupId)
            .slice(0, 50);
          okText({ count: files.length, files });
          return;
        }
        case 'musedeck_read_shared_file': {
          const fileId = String(args.fileId || '');
          if (!deps.groupOrg) throw new Error('GroupOrgManager unavailable');
          const resFile = deps.groupOrg.readSharedFile(fileId);
          okText(resFile);
          return;
        }
        case 'musedeck_send_group_message': {
          const groupId = String(args.groupId || '');
          const content = String(args.content || '').trim();
          if (!deps.groupOrg) throw new Error('GroupOrgManager unavailable');
          const sent = await deps.groupOrg.sendGroupMessage({ groupId, content });
          okText({ ok: true, messageId: sent.message.id, groupId });
          return;
        }
        case 'musedeck_dispatch_member': {
          const groupId = String(args.groupId || 'ogrp-proj-default');
          const memberId = String(args.memberId || '');
          const prompt = String(args.prompt || '').trim();
          if (!deps.groupOrg) throw new Error('GroupOrgManager unavailable');
          await deps.groupOrg.dispatchToMember({
            groupId,
            memberId,
            upstreamMemberId: ORG_USER_ID,
            prompt
          });
          okText({ ok: true, groupId, memberId, status: 'dispatched' });
          return;
        }
        case 'musedeck_list_checkpoints': {
          const list = deps.checkpoints?.listCheckpoints({
            projectId: typeof args.projectId === 'string' ? args.projectId : undefined,
            agentId: typeof args.agentId === 'string' ? args.agentId : undefined
          }) || [];
          okText({ count: list.length, checkpoints: list.slice(0, 30) });
          return;
        }
        default:
          jsonRpcError(res, id, -32601, `Unknown MCP tool: ${toolName}`);
          return;
      }
    } catch (err) {
      jsonRpcResponse(res, id, {
        content: [{ type: 'text', text: `Tool error: ${err instanceof Error ? err.message : String(err)}` }],
        isError: true
      });
    }
    return;
  }

  jsonRpcError(res, id, -32601, `Method not found: ${method}`);
}
