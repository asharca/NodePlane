export interface DocTableCell {
	text: string;
	topicId?: string;
	route?: string;
	mono?: boolean;
}

export type DocBlock =
	| { type: "paragraph"; text: string }
	| {
			type: "callout";
			variant?: "info" | "warning" | "success";
			title: string;
			text: string;
	  }
	| { type: "list"; items: string[] }
	| {
			type: "table";
			headers: string[];
			rows: DocTableCell[][];
	  }
	| { type: "code"; title?: string; language?: string; code: string }
	| { type: "steps"; items: Array<{ title: string; detail: string }> };

export interface DocSection {
	id: string;
	title: string;
	blocks: DocBlock[];
}

export interface DocPage {
	id: string;
	groupId: string;
	groupTitle: string;
	title: string;
	description: string;
	updatedLabel: string;
	leadCallout: {
		variant?: "info" | "warning" | "success";
		title: string;
		text: string;
	};
	sections: DocSection[];
}

export interface DocGroup {
	id: string;
	title: string;
	pageIds: string[];
}

export const DEFAULT_DOC_ID = "overview";

export const DOC_GROUPS: DocGroup[] = [
	{
		id: "intro",
		title: "概览",
		pageIds: ["overview"],
	},
	{
		id: "employee",
		title: "员工使用指南",
		pageIds: ["portal-quickstart", "portal-toggle"],
	},
	{
		id: "admin",
		title: "管理员与运维指南",
		pageIds: ["admin-approval", "traffic-analytics", "routing-rules"],
	},
	{
		id: "architecture",
		title: "架构与排查",
		pageIds: ["architecture", "faq"],
	},
];

export const DOC_PAGES: DocPage[] = [
	{
		id: "overview",
		groupId: "intro",
		groupTitle: "概览",
		title: "NodePlane 使用文档",
		description:
			"面向人和智源办公网的自助准入审批、全网网站访问分析、节点调度与分流规则使用指南。",
		updatedLabel: "适用当前生产实例 · 无需登录即可查阅",
		leadCallout: {
			variant: "info",
			title: "文档范围与角色边界",
			text: "本站无需登录即可浏览。普通员工可直接查看「员工使用指南」完成公司海外节点与遵义服务器的自助申请和开关切换；管理员可查阅「管理员与运维指南」中的审批、SmartDNS 流量分析与精细分流规则。",
		},
		sections: [
			{
				id: "about-site",
				title: "文档站与快速入口",
				blocks: [
					{
						type: "paragraph",
						text: "NodePlane 将办公网准入控制、RouterOS 地址列表联动、Mihomo 代理内核与全网 DNS 访问审计整合在同一个工作台内。所有权限和路由行为以当前线上运行实例为准。",
					},
					{
						type: "table",
						headers: ["入口", "适用角色", "主要用途"],
						rows: [
							[
								{ text: "https://np.rhzy.ai/portal", route: "/portal", mono: true },
								{ text: "全体员工" },
								{ text: "自助申请「公司海外节点」或「遵义服务器」，获批后一键开启/关闭" },
							],
							[
								{
									text: "https://np.rhzy.ai/oversea-access",
									route: "/oversea-access",
									mono: true,
								},
								{ text: "管理员" },
								{ text: "审批员工申请、直接授权测试设备、同步 RouterOS 与查看审计日志" },
							],
							[
								{ text: "https://np.rhzy.ai/traffic", route: "/traffic", mono: true },
								{ text: "管理员" },
								{ text: "按人员与内网设备统计实时/历史访问网站、流量与请求次数" },
							],
							[
								{ text: "https://np.rhzy.ai/rules", route: "/rules", mono: true },
								{ text: "管理员" },
								{ text: "管理平台分流规则与单主机指定节点规则（AND/SRC-IP-CIDR）" },
							],
						],
					},
				],
			},
			{
				id: "employee-docs",
				title: "员工使用指南",
				blocks: [
					{
						type: "table",
						headers: ["文档", "内容"],
						rows: [
							[
								{ text: "自助门户快速开始", topicId: "portal-quickstart" },
								{
									text: "通过 人和 SSO 登录、自动识别办公网 IP、多选申请「公司海外节点 / 遵义服务器」与时长选择",
								},
							],
							[
								{ text: "权限开关、补充申请与日常使用", topicId: "portal-toggle" },
								{
									text: "已批权限的独立开关、补充申请另一项权限、到期/收回处理与个人自备节点说明",
								},
							],
						],
					},
				],
			},
			{
				id: "admin-docs",
				title: "管理员与运维指南",
				blocks: [
					{
						type: "table",
						headers: ["文档", "内容"],
						rows: [
							[
								{ text: "准入审批与设备授权", topicId: "admin-approval" },
								{
									text: "审批队列多选放行、直接授权单台测试机、独立开关、收回权限与自动过期回收机制",
								},
							],
							[
								{ text: "流量查看与全网网站分析", topicId: "traffic-analytics" },
								{
									text: "融合 Mihomo、Hysteria2 与 SmartDNS，按流量或按次数下钻个人与内网设备访问站点",
								},
							],
							[
								{ text: "节点分组、测速与自定义分流", topicId: "routing-rules" },
								{
									text: "节点规划、多站点测速、Claude 住宅 IP 熔断保护，以及控制某主机访问某网站走指定节点",
								},
							],
						],
					},
				],
			},
			{
				id: "arch-docs",
				title: "网络架构与排查",
				blocks: [
					{
						type: "table",
						headers: ["文档", "内容"],
						rows: [
							[
								{ text: "网络架构与权限边界", topicId: "architecture" },
								{
									text: "贵阳 / 遵义办公网 DNS 分流、RouterOS 地址列表、门户保活端口与 OIDC 角色隔离",
								},
							],
							[
								{ text: "常见问题与排查", topicId: "faq" },
								{
									text: "IP 识别偏差、切换后 DNS 缓存延时、个人代理放行与 SSH 会话即时断连现象解答",
								},
							],
						],
					},
				],
			},
			{
				id: "conventions",
				title: "维护约定",
				blocks: [
					{
						type: "list",
						items: [
							"默认原则：公司网络仅按需管控「公司海外节点」和「遵义内部服务器资源」，不会拦截员工自备的个人代理节点。",
							"安全原则：门户 Web（80/443）与公司 SSO/DNS 通道始终放行，即使处于受限状态也能正常登录并提交申请。",
							"行为以当前运行代码与路由器策略为准；使用右上方「复制 Markdown」可随时导出本页内容。",
						],
					},
				],
			},
		],
	},
	{
		id: "portal-quickstart",
		groupId: "employee",
		groupTitle: "员工使用指南",
		title: "自助门户快速开始",
		description:
			"介绍如何通过公司 人和 SSO 登录自助门户，识别本机内网 IP 并提交「公司海外节点」与「遵义服务器」开通申请。",
		updatedLabel: "适用角色：全体员工",
		leadCallout: {
			variant: "success",
			title: "免密统一登录",
			text: "所有公司员工均可在 https://np.rhzy.ai/login 点击「使用 人和 SSO 登录」进入自助门户；无需联系管理员单独创建本地账号。",
		},
		sections: [
			{
				id: "steps",
				title: "四步完成申请",
				blocks: [
					{
						type: "steps",
						items: [
							{
								title: "1. 访问自助门户并登录",
								detail:
									"在连接公司办公 Wi-Fi 或有线网的设备上打开 https://np.rhzy.ai/portal（未登录时会自动跳转到登录页），点击「使用 人和 SSO 登录」。",
							},
							{
								title: "2. 确认自动识别的内网 IP",
								detail:
									"门户会读取请求真实来源地址并自动填入当前设备 IP（贵阳 192.168.10/11/20.x 或遵义 10.0.1/10/200.x），同时将设备与当前员工账号绑定。若手机/电脑刚切换网络导致识别有误，下拉刷新页面或手动修改输入框中的内网 IP 即可。",
							},
							{
								title: "3. 多选需要申请的权限范围",
								detail:
									"可单独勾选或同时勾选「公司海外节点」（用于访问海外技术文档、GitHub、AI 工具等）与「遵义服务器」（用于连接遵义内网服务器 SSH、数据库、运维端口）。",
							},
							{
								title: "4. 选择时长并填写用途提交",
								detail:
									"选择申请时长并简要填写用途说明后点击「提交开通申请」。审批前如需修改范围或 IP，可随时点击「撤回申请」重新提交。",
							},
						],
					},
				],
			},
			{
				id: "duration-presets",
				title: "申请时长预设说明",
				blocks: [
					{
						type: "table",
						headers: ["时长选项", "默认行为", "适用场景"],
						rows: [
							[
								{ text: "2 小时 (2h)", mono: true },
								{ text: "批准或开启后 2 小时自动关闭并从路由器移除" },
								{ text: "临时调试、短时拉取海外依赖或登录服务器排查问题" },
							],
							[
								{ text: "当天有效 (today)", mono: true },
								{ text: "默认推荐，当日 23:59:59（北京时间）自动切回受限" },
								{ text: "日常研发、全天查阅文档或处理当天部署任务" },
							],
							[
								{ text: "7 天 (7d)", mono: true },
								{ text: "7×24 小时内有效，到期后需重新发起申请" },
								{ text: "阶段性项目联调、持续一周的跨地域服务运维" },
							],
							[
								{ text: "长期权限 (permanent)", mono: true },
								{ text: "授权本身不过期；但每次开启仍可选单次加速时段防止忘关" },
								{ text: "专职运维、核心研发等高频使用设备（由管理员审批确定）" },
							],
						],
					},
				],
			},
		],
	},
	{
		id: "portal-toggle",
		groupId: "employee",
		groupTitle: "员工使用指南",
		title: "权限开关、补充申请与日常使用",
		description:
			"说明审批通过后如何在「仅国内直连」与已授权通道之间秒级切换、如何补充申请另一项权限，以及到期或被收回后的处理方式。",
		updatedLabel: "适用角色：全体员工",
		leadCallout: {
			variant: "info",
			title: "个人自备节点不受拦截",
			text: "当设备处于「仅国内直连」或未获批状态时，公司网络仅屏蔽公司海外出口通道和遵义服务器受控端口，不会阻断或干扰您设备上的自备个人代理软件。",
		},
		sections: [
			{
				id: "independent-toggles",
				title: "独立开关与自动切回",
				blocks: [
					{
						type: "paragraph",
						text: "审批通过后，/portal 首页会根据您名下已批准的权限范围展示对应的控制卡片。「公司海外节点」和「遵义服务器」互不干扰，可以分别开启或关闭：",
					},
					{
						type: "list",
						items: [
							"开启公司海外节点：路由器会放行海外目标流量并启用智能域名解析，卡片中同步显示剩余有效时间，到期自动切回仅国内直连。",
							"开启遵义服务器：路由器立即放行对应设备访问 10.0.0.0/24、10.0.1.0/24、10.0.10.0/24、10.0.200.0/24 下的 SSH、数据库和运维端口。",
							"点击关闭即刻断流：关闭海外节点会同步拦截残留 FakeIP 会话；关闭遵义服务器会立即向已有连接返回 TCP Reset，确保权限即时收敛。",
						],
					},
				],
			},
			{
				id: "supplementary-apply",
				title: "补充申请另一项权限",
				blocks: [
					{
						type: "paragraph",
						text: "如果您的设备最初只申请了其中一项权限（例如先获批了「公司海外节点」），后续工作需要补充「遵义服务器」权限时：",
					},
					{
						type: "list",
						items: [
							"在门户主卡片下方点击「补充申请遵义服务器」（或「补充申请公司海外节点」）。",
							"审批期间不影响已获批权限的正常开关与使用；新权限批准后系统会自动保留原权限和当前开关状态，并合并升级截止时间。",
						],
					},
				],
			},
			{
				id: "expired-or-revoked",
				title: "授权过期或被收回",
				blocks: [
					{
						type: "callout",
						variant: "warning",
						title: "何时需要重新提交申请",
						text: "若只是单次开启时段到期（例如长期授权设备开启了 2h 加速到期），您可以直接再次点击开启按钮；若整条授权（7 天 / 当天有效 / 长期）已到期或被管理员「收回」，页面会隐藏开关并提示重新发起申请。",
					},
				],
			},
		],
	},
	{
		id: "admin-approval",
		groupId: "admin",
		groupTitle: "管理员与运维指南",
		title: "准入审批与设备授权",
		description:
			"介绍管理员如何在 /oversea-access 处理待审批请求、调整批复范围与时长、直接授权灰度测试设备，以及管理路由器联动同步。",
		updatedLabel: "适用角色：管理员 (admin)",
		leadCallout: {
			variant: "info",
			title: "双地址列表联动机制",
			text: "审批通过和开关变更会通过 RouterOS MCP 实时写入对应站点路由器的 OVERSEA-PORTAL-USERS（海外节点）与 ZUNYI-SERVER-USERS（遵义服务器）地址列表；后台每分钟还会自动巡检到期会话并重同步失败项。",
		},
		sections: [
			{
				id: "review-flow",
				title: "审批待处理申请",
				blocks: [
					{
						type: "list",
						items: [
							"复核申请范围：待审批卡片展示申请人、归属站点、设备 IP、申请范围标签和用途说明，管理员可通过右侧「批海外节点 / 批遵义服务器」复选框在批准前微调实际放行范围。",
							"覆写授权时长：可在下拉框选择「按申请时长」或改签为 2 小时 / 当天有效 / 7 天 / 长期权限，并填写可选审批备注。",
							"补充申请自动合并：对同一设备已有有效授权的增补申请，批准后会自动合并新旧范围并保留原有开关状态，不中断已开启的会话。",
						],
					},
				],
			},
			{
				id: "direct-grant",
				title: "直接授权与灰度操作",
				blocks: [
					{
						type: "paragraph",
						text: "在「准入审批」右上角点击「直接授权设备」，可直接输入办公网内网 IP（贵阳或遵义）、勾选需要放行的范围（公司海外节点 / 遵义服务器）、设定时长并决定是否立即开启。",
					},
					{
						type: "table",
						headers: ["按钮动作", "影响范围", "说明"],
						rows: [
							[
								{ text: "海外开 / 海外关" },
								{ text: "OVERSEA-PORTAL-USERS", mono: true },
								{ text: "代员工临时开启或暂停海外加速，不吊销其海外授权资格" },
							],
							[
								{ text: "服务器开 / 服务器关" },
								{ text: "ZUNYI-SERVER-USERS", mono: true },
								{ text: "代员工开启或关闭遵义内网服务器端口访问，不吊销资格" },
							],
							[
								{ text: "收回" },
								{ text: "双列表同时摘除" },
								{ text: "立即关闭两项开关并从路由器彻底移除，需重新申请才可再用" },
							],
							[
								{ text: "全量同步 ROS" },
								{ text: "guiyang / zhuhailu", mono: true },
								{ text: "手动触发到期回收并将当前有效会话幂等补推到路由器" },
							],
						],
					},
				],
			},
		],
	},
	{
		id: "traffic-analytics",
		groupId: "admin",
		groupTitle: "管理员与运维指南",
		title: "流量查看与全网网站分析",
		description:
			"了解 /traffic 如何汇总 Mihomo、Hysteria2 与全网 SmartDNS 查询日志，实现按人、按内网设备及按访问次数/流量的精细化网站分析。",
		updatedLabel: "适用角色：管理员 (admin)",
		leadCallout: {
			variant: "success",
			title: "全网覆盖，不止代理流量",
			text: "即便办公网设备未开启海外代理（仅直连访问国内站点），贵阳与遵义所有走路由器 DNS 的解析行为都会被 SmartDNS sidecar 每 30 秒分钟级聚合入库，与 Mihomo 代理流量互补。",
		},
		sections: [
			{
				id: "sort-modes",
				title: "按流量与按次数双维度分析",
				blocks: [
					{
						type: "list",
						items: [
							"按流量排序：聚焦实际产生代理或隧道上下行字节数的主机与站点（例如视频、下载、AI API 大载荷、Git 拉取等）。",
							"按次数排序：聚焦通过 SmartDNS 捕获到的域名解析频次，能够完整还原直连办公网页（微信、企业邮箱、国内文档、百度等）与正在活跃访问的站点。",
							"国内站点自动归纳：系统会先识别主流国内办公、AI、社交、影音、电商域名及 .cn 域，排除 .in-addr.arpa / .local 等内网噪声后再呈现在人员详情中。",
						],
					},
				],
			},
			{
				id: "identity-binding",
				title: "人员与设备归属绑定",
				blocks: [
					{
						type: "paragraph",
						text: "为避免审计页面只看到冷冰冰的内网 IP（例如 192.168.10.x），系统通过两条路径自动建立「人 ↔ 设备」关联：",
					},
					{
						type: "list",
						items: [
							"自助门户自动绑定：员工登录 /portal 或管理员审批其申请后，系统会自动将 SSO 姓名写入 gateway_device_aliases.owner_display_name。",
							"手动备注兜底：在 /traffic 设备抽屉中仍可手动修改设备别名、备注或切换基础设施标记。",
						],
					},
				],
			},
		],
	},
	{
		id: "routing-rules",
		groupId: "admin",
		groupTitle: "管理员与运维指南",
		title: "节点分组、测速与自定义分流",
		description:
			"介绍节点分组规划、多站点测速规则、Claude 住宅 IP 熔断机制，以及如何在 /rules 控制特定主机访问特定网站走指定节点。",
		updatedLabel: "适用角色：管理员 (admin)",
		leadCallout: {
			variant: "warning",
			title: "Claude 住宅节点故障即阻断",
			text: "Claude 分组严格锁定在住宅节点链路。一旦后台探测发现住宅出口异常，护栏会自动将该策略组切换为拒绝（Fail-Closed），避免误飘到机房 IP 导致封号。",
		},
		sections: [
			{
				id: "groups-and-speedtest",
				title: "精简分组与多站点测速",
				blocks: [
					{
						type: "paragraph",
						text: "节点池按实际业务场景收敛为核心分组（Claude、AI-其他、Google、开发与微软、社交通讯、媒体与下载、金融支付、国外兜底），测速基准同时验证 GitHub 等多目标连通性与延迟，并将结果直接反馈给自动选优策略组。",
					},
				],
			},
			{
				id: "host-domain-node",
				title: "控制某主机访问某网站走某节点",
				blocks: [
					{
						type: "paragraph",
						text: "到达 10.0.10.4 Mihomo 的贵阳与遵义流量均保留真实内网来源 IP。管理员可在 /rules 页点击新增规则，类型选择 RAW（原始表达式 / 复合规则），编写如下 AND 规则并拖到规则列表最顶部即可生效：",
					},
					{
						type: "code",
						title: "Mihomo 复合规则示例（按主机 + 域名指定出口节点或策略组）",
						language: "yaml",
						code: `# 1. 某主机访问特定域名后缀 → 强制走单个固定节点
AND,((SRC-IP-CIDR,192.168.10.107/32),(DOMAIN-SUFFIX,openai.com)),🏠静态住宅ip

# 2. 某主机访问一组开发站点 → 走高速智选组
AND,((SRC-IP-CIDR,192.168.10.107/32),(OR,((DOMAIN-SUFFIX,github.com),(DOMAIN-SUFFIX,npmjs.org)))),高速-智选

# 3. 某主机访问精确域名 → 强制直连或禁止（拦截 / 拒绝）
AND,((SRC-IP-CIDR,192.168.10.107/32),(DOMAIN,api.example.com)),直连`,
					},
					{
						type: "list",
						items: [
							"生效前提：必须将该规则拖动至 /rules 顶部（排在 Claude、Google、国外兜底 等通用规则之前），因为 Mihomo 按自上而下首条命中执行。",
							"通道前提：只有经过 Mihomo 的海外流量（且设备已开启公司海外通道）才会匹配上述规则；纯国内直连流量在路由器侧即直接出网，不经过 Mihomo。",
							"长期建议：若要长期对某台电脑做定向分流，建议先在 RouterOS DHCP 中将其内网 IP 设为静态租约绑定。",
						],
					},
				],
			},
		],
	},
	{
		id: "architecture",
		groupId: "architecture",
		groupTitle: "架构与排查",
		title: "网络架构与权限边界",
		description:
			"梳理客户端请求在 RouterOS、SmartDNS、Mihomo 与 NodePlane 全局 RBAC 之间的完整流向及安全边界。",
		updatedLabel: "适用角色：全体读者 / 运维排查",
		leadCallout: {
			variant: "info",
			title: "设计目标：默认安全、互不干扰",
			text: "未授权设备默认只能直连国内互联网并访问公司内部 Web 入口；门户认证与 SSO 路径在 DNS 和防火墙两层均有独立保活通道，防止出现「没权限导致打不开申请页」的死锁。",
		},
		sections: [
			{
				id: "traffic-flow",
				title: "请求与控制流向",
				blocks: [
					{
						type: "code",
						title: "办公网流量与控制平面流向",
						language: "text",
						code: `办公设备 (192.168.10.x / 10.0.1.x)
  ├── DNS 查询 (:53)
  │     ├── 未开海外权限 ──▶ SmartDNS gui-direct (223.6.6.6 / 120.53.53.53 + 内网域真实 IP)
  │     └── 已在 OVERSEA-PORTAL-USERS ──▶ SmartDNS gui-office (FakeIP + 海外域名分流)
  │
  ├── 访问公司海外节点 / 国际站点
  │     ├── 未授权 ──▶ 路由器国内直连 / 阻断残留 FakeIP (个人自备加密代理隧道不拦截)
  │     └── 已授权 ──▶ 10.0.10.4 Mihomo (执行精细分流 + Claude 熔断 + 流量统计)
  │
  └── 访问遵义内部服务器 (10.0.0/1/10/200.0/24)
        ├── 10.0.10.2 / 10.0.1.2 的 DNS 与 80/443 ──▶ 始终放行 (门户/SSO/内网 Web 永不断连)
        └── 其他主机或端口 (SSH/DB/Redis 等) ──▶ 需设备在 ZUNYI-SERVER-USERS 中放行`,
					},
				],
			},
			{
				id: "ros-lists",
				title: "RouterOS 地址列表与 RBAC 角色",
				blocks: [
					{
						type: "table",
						headers: ["对象", "作用", "管理方式"],
						rows: [
							[
								{ text: "OVERSEA-PORTAL-USERS", mono: true },
								{ text: "当前开启公司海外节点的设备 IP 列表（带会话超时期限）" },
								{ text: "NodePlane 审批/开关自动同步与到期摘除" },
							],
							[
								{ text: "ZUNYI-SERVER-USERS", mono: true },
								{ text: "当前开启遵义内网服务器访问权限的设备 IP 列表" },
								{ text: "NodePlane 审批/开关自动同步与到期摘除" },
							],
							[
								{ text: "user 角色 (OIDC)", mono: true },
								{ text: "仅可调用 /gateway/portal/me、apply、toggle、cancel" },
								{ text: "后端全局 RBAC 中间件拦截一切管理员接口与页面" },
							],
							[
								{ text: "admin 角色 (OIDC / 本地)", mono: true },
								{ text: "可进入完整控制台、审批台、流量分析、规则管理与门户" },
								{ text: "通过 OIDC 管理员白名单或角色声明识别" },
							],
						],
					},
				],
			},
		],
	},
	{
		id: "faq",
		groupId: "architecture",
		groupTitle: "架构与排查",
		title: "常见问题与排查",
		description:
			"汇总员工和管理员在日常使用自助门户、双开关切换与规则分流时最常遇到的问题。",
		updatedLabel: "适用角色：全体读者",
		leadCallout: {
			variant: "info",
			title: "先刷新确认当前设备 IP",
			text: "超过一半的开关无感问题源自手机或电脑切换 Wi-Fi 后 IP 变化、或浏览器短时缓存了关闭前的 DNS 记录。",
		},
		sections: [
			{
				id: "faq-ip",
				title: "1. 门户显示的不是我当前的办公设备 IP 怎么办？",
				blocks: [
					{
						type: "paragraph",
						text: "请先确认设备直连公司办公 Wi-Fi/有线网且未挂全局代理访问 np.rhzy.ai，然后刷新门户页面。如果您在家里/外网或代其他设备提交申请，可直接在「申请开通的办公设备 IP」输入框中手动填写目标设备在公司内的静态/租约 IP。",
					},
				],
			},
			{
				id: "faq-toggle-delay",
				title: "2. 刚开启或关闭「公司海外节点」，浏览器为什么没立刻变化？",
				blocks: [
					{
						type: "paragraph",
						text: "路由器策略会在秒级更新并主动向残留 FakeIP 连接发送 RST 断连，但手机/浏览器本身可能缓存了 10～30 秒的 DNS 解析结果。关闭或开启后新开一个标签页，或短暂关闭/重开设备 Wi-Fi 即可立即刷新系统 DNS 缓存。",
					},
				],
			},
			{
				id: "faq-personal-proxy",
				title: "3. 未开启公司海外节点时，我自己电脑上的代理软件还能用吗？",
				blocks: [
					{
						type: "paragraph",
						text: "可以。公司门户未开启海外节点时仅关闭公司统一提供的海外加速与 FakeIP 网关，不拦截员工个人终端发起的自备节点流量；且个人自备服务器的域名在直连 DNS 组下会直接解析为真实公网 IP。",
					},
				],
			},
			{
				id: "faq-ssh-cut",
				title: "4. 为什么关闭「遵义服务器」后，之前连着的 SSH 或数据库也断了？",
				blocks: [
					{
						type: "paragraph",
						text: "这是刻意设计的安全行为。遵义服务器拦截规则位于防火墙连接状态跟踪放行（established/related）之前，一旦员工关闭开关、权限到期或管理员点击「收回」，路由器会立即回包切断现有会话，不会留下长期悬空的隐形通道。",
					},
				],
			},
			{
				id: "faq-non-admin",
				title: "5. 普通员工为什么看不到左侧控制台和流量分析菜单？",
				blocks: [
					{
						type: "paragraph",
						text: "系统已在前后端双层开启全局角色隔离（RBAC）：普通员工账号（role=user）登录后默认进入精简的 /portal 自助门户，所有管理员界面和后端 API 仅对管理员（role=admin）开放。",
					},
				],
			},
		],
	},
];

const DOC_MAP = new Map<string, DocPage>(DOC_PAGES.map((p) => [p.id, p]));

export function getDocPage(id?: string): DocPage {
	const key = (id ?? "").trim();
	return DOC_MAP.get(key) ?? DOC_PAGES[0];
}

export function getDocAdjacent(id: string): {
	prev: DocPage | null;
	next: DocPage | null;
} {
	const idx = DOC_PAGES.findIndex((p) => p.id === id);
	if (idx < 0) return { prev: null, next: DOC_PAGES[1] ?? null };
	return {
		prev: idx > 0 ? DOC_PAGES[idx - 1] : null,
		next: idx < DOC_PAGES.length - 1 ? DOC_PAGES[idx + 1] : null,
	};
}

export function docPageToMarkdown(page: DocPage): string {
	const lines: string[] = [
		`# ${page.title}`,
		"",
		page.description,
		"",
		`> **${page.leadCallout.title}**：${page.leadCallout.text}`,
		"",
	];

	for (const sec of page.sections) {
		lines.push(`## ${sec.title}`, "");
		for (const blk of sec.blocks) {
			switch (blk.type) {
				case "paragraph":
					lines.push(blk.text, "");
					break;
				case "callout":
					lines.push(`> **${blk.title}**：${blk.text}`, "");
					break;
				case "list":
					for (const item of blk.items) {
						lines.push(`- ${item}`);
					}
					lines.push("");
					break;
				case "steps":
					for (const step of blk.items) {
						lines.push(`- **${step.title}**：${step.detail}`);
					}
					lines.push("");
					break;
				case "table": {
					lines.push(`| ${blk.headers.join(" | ")} |`);
					lines.push(`| ${blk.headers.map(() => "---").join(" | ")} |`);
					for (const row of blk.rows) {
						lines.push(
							`| ${row.map((c) => (c.mono ? `\`${c.text}\`` : c.text)).join(" | ")} |`,
						);
					}
					lines.push("");
					break;
				}
				case "code":
					if (blk.title) {
						lines.push(`**${blk.title}**`, "");
					}
					lines.push(`\`\`\`${blk.language ?? ""}`, blk.code, "```", "");
					break;
			}
		}
	}

	return lines.join("\n").trim() + "\n";
}
