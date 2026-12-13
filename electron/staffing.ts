type DetectedCli = {
  id: string;
  installed: boolean;
  models: string[];
  config: {
    enabled: boolean;
    allowedModels?: string[];
    scannedModels?: string[];
    defaultModel: string;
    authMode: string;
    roles?: string[];
  };
};
type FmcState = {
  userProfile?: { profession: string; purposes: string[]; customNote?: string };
  projects: { id: string; name: string; description?: string }[];
  orgGroups?: { kind: string; name: string; projectId?: string; description?: string }[];
  modelProfiles?: Record<string, { summary: string; strengths?: string[] }>;
};
type BenchmarkCache = { digest: string; sources: { highlights: string[] }[] };
export function modelsFor(c?: DetectedCli) {
  if (!c) return [];
  const { allowedModels, scannedModels, defaultModel, authMode } = c.config;
  const pool = allowedModels?.length
    ? allowedModels
    : scannedModels?.length
      ? scannedModels
      : authMode === 'api_key'
        ? []
        : c.models;
  return [
    ...new Set(
      [...(allowedModels?.length && !allowedModels.includes(defaultModel) ? [] : [defaultModel]), ...pool].filter(
        Boolean
      )
    ),
  ];
}

export const domains = [
  {
    name: '科研写作部',
    match: /研究|硕士|博士|科研|论文|学术|文献|实验|写作|大学|research|paper/i,
    roles: [
      [
        '文献调研',
        '文献 检索 搜索 research retrieval',
        '按主题建立证据表，逐条标注出处、年份、局限。无法核实的引用单列，禁止杜撰。',
      ],
      ['创新研究', '创新 推理 reasoning', '对照已有方法，提出可证伪的假设、对照实验与失败条件。'],
      ['论文写作', '写作 学术 writing', '先列论点和证据，再组织段落，保留数据单位和引用编号。'],
      ['语言润色', '润色 翻译 language', '提供原句、修订和原因，保持术语、数字、结论强度不变。'],
      ['同行审阅', '审阅 评审 推理', '按严重程度提交方法缺陷、证据缺口和修改建议，附段落定位。'],
    ],
  },
  {
    name: '软件工程部',
    match: /软件|编程|代码|开发|工程师|程序|前端|后端|网站|cli|app|code|web|electron/i,
    roles: [
      ['工程开发', '编程 代码 工程 coding code', '先核对接口与依赖。交付最小改动、复现步骤、测试结果及回退办法。'],
      ['界面设计', '设计 前端 多模态 ui frontend', '核对交互状态、键盘可用性和窄屏布局，列出视觉验收点。'],
      ['质量审查', '审查 测试 推理 review', '独立复核变更，按优先级列出复现、预期和实测差异，明确未测范围。'],
    ],
  },
  {
    name: '艺术创作部',
    match: /艺术|创作|插画|动画|美术|绘画|视觉|视频|设计|artwork|video/i,
    roles: [
      ['视觉策划', '视觉 图像 多模态 vision', '给出构图、配色、比例与素材清单，标明来源和使用约束。'],
      ['创意制作', '创意 创作 图像', '按选定方向制作可编辑交付物，附尺寸、版本与导出说明。'],
    ],
  },
  {
    name: '综合事务部',
    match: /行政|办公|管理|运营|商务/i,
    roles: [['项目协调', '规划 总结 长文本', '明确目标、负责人、截止时间与阻塞点，交付可勾选行动清单。']],
  },
];

export function suggestPosts(state: FmcState, clis: DetectedCli[], cache?: BenchmarkCache) {
  const profile = state.userProfile;
  const needs = [
    profile?.profession,
    ...(profile?.purposes || []),
    profile?.customNote,
    ...(state.projects || []).filter((p) => p.id !== 'proj-default').map((p) => p.name + ' ' + p.description),
    ...(state.orgGroups || [])
      .filter((g) => g.kind === 'project' && g.projectId !== 'proj-default')
      .map((g) => g.name + ' ' + g.description),
  ].join(' ');
  const matched = domains.filter((d) => d.match.test(needs));
  const lines = [cache?.digest || '', ...(cache?.sources || []).flatMap((s) => s.highlights)]
    .join('\n')
    .split(/[。\n；]/);
  const choices = clis
    .filter((c) => c.installed && c.config.enabled)
    .flatMap((c) =>
      modelsFor(c).map((model) => {
        const profile = state.modelProfiles?.[model];
        const evidence = lines.filter((l) => l.toLowerCase().includes(model.toLowerCase())).join(' ');
        return {
          cliId: c.id,
          model,
          evidence,
          summary: [profile?.summary, ...(profile?.strengths || []), ...(c.config.roles || []), evidence]
            .join(' ')
            .toLowerCase(),
        };
      })
    );
  return (matched.length ? matched : domains.slice(-1)).flatMap((d) =>
    d.roles.flatMap(([role, keywords, method], i) => {
      const score = (x: (typeof choices)[number]) =>
        keywords.split(' ').filter((k) => x.summary.includes(k)).length;
      const best = [...choices].sort((a, b) => score(b) - score(a))[0];
      if (!best) return [];
      return [
        {
          department: d.name,
          team: role + '组',
          nickname: role + '专员',
          persona: method,
          cliId: best.cliId,
          model: best.model,
          reason: score(best)
            ? '匹配 ' +
              keywords
                .split(' ')
                .filter((k) => best.summary.includes(k))
                .join(' / ')
            : '暂无对应评测，按可用顺序候选',
          primary: i === 0,
        },
      ];
    })
  );
}
export type Post = ReturnType<typeof suggestPosts>[number];

export function parseProposal(text: string, token: string, clis: DetectedCli[]): Post[] {
  const start = text.indexOf(token + '[');
  const end = text.indexOf(']' + token, start + token.length);
  if (start < 0 || end < 0) return [];
  const rows: unknown = JSON.parse(text.slice(start + token.length, end + 1));
  if (!Array.isArray(rows)) return [];
  return rows
    .filter(
      (r) =>
        r &&
        ['department', 'team', 'nickname', 'persona', 'cliId', 'model', 'reason'].every(
          (k) => typeof r[k] === 'string' && r[k].trim() && r[k].length < 600
        ) &&
        clis.some((c) => c.id === r.cliId && c.installed && c.config.enabled && modelsFor(c).includes(r.model))
    )
    .slice(0, 10)
    .map((r) => ({ ...r, primary: true }));
}
