# SeeO 外链现状与增长计划（BACKLINK_GROWTH_PLAN）

- 任务编号：BING-SEO-01
- 日期：2026-12-28
- 修订：BING-SEO-03（2026-12-28）依据 `RELEASE_GATE_REVIEW.md` 复核结果修正目标状态、按 A–E 重新分级，并补充月度追踪指标。**本文件所有平台均为潜在渠道（Potential Outreach Target），不是已确认外链（Verified Backlink）。**
- 对象：https://www.seeo.asia
- 约束：本文件只做调查、公开验证与计划，**未发送任何邮件/私信、未提交任何表单、未注册任何账号、未购买任何服务、未发布任何内容**。后续所有外部动作由 Owner 执行或明确授权后执行。

---

## 一、外链现状基线（B1）

### 1.1 Bing Webmaster Tools 数据：BLOCKED

本环境**没有 Bing Webmaster Tools 账号的只读访问权限**（无登录会话、无 API Key，且任务禁止索取账号密码或绕过授权）。因此以下数据**无法采集，未做任何估算或伪造**：

- Backlinks 报告（外链总数、指向页面、来源页面、锚文本、发现日期）
- Referring Domains 报告（引用域名数、各域名链接数）
- 主要引用域名排行与 Top Linking Pages
- 链接类型（dofollow / nofollow / sponsored / UGC）

**解除阻塞所需（任选其一，由 Owner 提供）**：

1. Bing Webmaster Tools → Backlinks → Export 导出 CSV（含 Source URL、Target URL、Anchor text、Link type、First seen 列），以及 Referring domains 导出；放入任意本地路径并告知路径；或
2. 在 Bing Webmaster Tools 中为 SeeO 站点生成只读 API Key（Settings → API access → API Key）并通过本地安全方式提供；或
3. 直接提供一份不含账号凭据的导出文件截图/CSV。

在拿到导出数据之前，**本报告不对“Bing 眼中的外链总数/引用域数”下任何结论**。

### 1.2 内部台账与公开只读实测（2026-12-28）

数据来源：
- 项目已有台账 `seo-growth/directory-submissions.csv`、`seo-growth/round6-submission-results-2026-11-03.md`、`seo-growth/final-submission-state-2026-11-03.md`、`seo-growth/linkable-assets.md`、`seo-growth/backlink-opportunities.md`（均为历史内部记录，日期 2026-08-27 至 2026-11-03，不作为“当前已获链接”直接采信）；
- 本次用真实 Chrome（headless CDP）对公开页面做只读访问，核验页面是否存活、标题、以及指向 seeo 的链接 `rel` 属性（2026-12-28）。Cloudflare 拦截的站点不做任何结论。

| 现有站外页面 | 平台类型 | 2026-12-28 实测结果 | 指向 SeeO 的链接实测 | 结果归类 | 备注 |
|---|---|---|---|---|---|
| https://eztoolset.com/tools/seeo/ | 工具目录（第三方自动生成/维护的 profile） | HTTP 200，标题 “SeeO in 2026: Pricing, Plans and Alternatives \| EZToolset” | 官网链接经 `eztoolset.com/visit/seeo/` 跳转，`rel="nofollow noopener"` | nofollow 链接（非高质量引用） | 页面内容基于旧版官网（仍写有 Backlink analysis = Yes、旧版定价），页面存在 “Claim SeeO” 入口（`/vendor/claim/seeo/`）；应认领并更正 |
| https://geekchamp.com/products/seeo/review/ | 工具评测/目录 | HTTP 200，标题 “SeeO review (2026): pricing, features, verdict \| GeekChamp” | 指向 `/pricing` 的链接 `rel="noopener nofollow"`；另有 `/go/seeo/` 为 `nofollow sponsored noopener` | nofollow 链接（评测内容） | 内容基于 2026-09 旧官网，含过期的 Backlink Analysis 宣称，需联系更正 |
| https://www.itechfaqs.com/visit/seeo | 跳转型目录站 | 直接 302 跳转到 `https://www.seeo.asia/zh?ref=itechfaqs.com`，无法定位收录页本体 | 跳转链接非文章内直接链接，rel 未能核验 | 未确认（不计入外链成果） | `ref=itechfaqs.com` 可用于来源追踪 |
| AlternativeTo | 软件替代平台 | 台账记录 2026-11-03 已提交，状态 “Normal queue / Waiting since Nov 3, 2026”；本次公开页核验被 Cloudflare 拦截 | 未收录前无链接 | 待审核（非已获链接） | 队列可能数月；禁止把“已提交”表述为“已获外链” |
| SoMuch.com | 通用目录 | 台账记录已提交（Link ID 3970004），需邮箱点击确认链接后才收录；无收件授权 | 无 | 待确认（非已获链接） | 需 Owner 在 support@seeo.asia 收件箱确认 |
| FinancesOnline | 软件评测平台 | 台账记录已提交待确认，站内搜索无 SeeO 记录 | 无 | 待确认（未证实） | 不重复提交 |
| PitchWall (pitchwall.co) | 创业产品目录 | 台账记录 2026-11-03 免费档提交成功，审核中；本次核验首页可访问（“PitchWall - Discover New AI Products Every Day”） | 未收录前无链接 | 待审核（非已获链接） | 免费队列审核周期长 |

**当前可确认的外链基线（仅基于上述可公开验证的部分）**：

- 可确认的**已上线第三方页面**：3 个（EzToolSet、GeekChamp、iTechFAQs 跳转）。其中前两个指向 SeeO 的链接均为 **nofollow**；第三个为跳转链路，无法确认收录页与 `rel`。
- 可确认的**高质量编辑引用域**：**0 个**（EzToolSet/GeekChamp 为自动聚合或评测目录，且为 nofollow）。
- 可确认的 **dofollow 外链**：**0 条**（不含站内与自家社交账号）。
- 其余均为“已提交待审核/待确认”，**不计入已获外链**。
- Bing 口径的外链总数/引用域：BLOCKED（见 1.1）。

### 1.3 四类结果必须分开统计（口径定义）

| 类别 | 定义 | 是否计入 SEO 外链成果 | SeeO 当前确认数 |
|---|---|---|---|
| A. 有效高质量引用域（Referring domain） | 独立域名、编辑/人工审核收录、主题相关、链接可被抓取且为 dofollow、页面本身有真实流量或权威度 | 是（最高价值） | 0 |
| B. 实际 Backlink | 具体指向 SeeO 某 URL 的链接条目（可用于外链总数统计，含 nofollow 需另标） | 是（按 URL 计数） | 公开可验证 3 条（均 nofollow/跳转，见上表） |
| C. nofollow 链接 | `rel="nofollow"` 的目录/评测/导航链接、品牌提及 | 否（仅发现与信任信号） | 2 条已实测确认 nofollow（EzToolSet、GeekChamp）+ 1 条跳转 |
| D. 社交曝光 | 发帖浏览量、点赞、转发、社区讨论 | 否（不是外链） | 未建立追踪，无法量化 |

> 任何汇报不得把 C/D 计为 A/B；不得把“已提交”写成“已收录”。

---

## 二、SeeO 现有外链资产价值审核（B2）

以 2026-12-28 线上可访问的 29 个可索引路径（58 个 EN/ZH URL，另 2 个停用路径为 noindex）为准。结合 `docs/operations/R30_GROWTH_PLAYBOOK.md` 的真实功能状态：

| 资产 | URL 示例 | 外链价值 | 审核结论 |
|---|---|---|---|
| 免费技术审计入口（首页 + `/features/seo-audit`） | `/`, `/features/seo-audit` | **高** | 自建爬虫技术审计（quick/daily，最多 45 项检查、按优先级给修复理由、修复后复验）是当前**真实可用**的核心能力，免注册即可跑；是最好的深链与引用落地页 |
| SEO 问题修复指南（Hub + 9 个子页） | `/seo-issues`, `/seo-issues/thin-content` 等 | **高** | 10 个真实问题类型（重复标题、缺 canonical、未收录、内链断裂、sitemap 错误、慢页面、薄内容、孤岛页、关键词蚕食）逐页给出成因、检测项、处理顺序；适合被教程/清单/论坛回答引用 |
| 3 篇操作教程 | `/guides/how-to-do-a-technical-seo-audit`, `/guides/how-to-track-keyword-rankings`, `/guides/how-to-analyze-backlinks` | **中** | 结构完整可引用；注意后两篇涉及排名/外链数据时须如实说明需配置 SerpApi/DataForSEO，不得作为“可直接查真实数据”的证据 |
| 文档 | `/docs` | **中** | 说明产品边界与用法，可被教程引用；需与真实可用状态保持一致 |
| 对比页 | `/alternatives/semrush`, `/alternatives/ahrefs` | **中低** | 可承接 “X alternative” 长尾，但只应作事实性对比，不宣称未配置的数据能力 |
| 定价 / 更新日志 / 关于 / 法务 | `/pricing`, `/changelog`, `/about`, `/privacy`, `/terms`, `/refund`, `/contact` | **低** | 目录 listing 与信任页需要；不主动吸引编辑链接 |
| 停用页 | `/tools/backlink-checker`, `/features/backlink-analysis` | **不可用作引用资产** | 当前 noindex、`BACKLINK_CHECKER_ENABLED` 默认关闭、DataForSEO 未配置、不返回真实数据；**不得对外 pitch、不得作为外链落地页** |
| 依赖未配置 provider 的功能页 | `/features/rank-tracking`, `/features/keyword-research`, `/features/competitor-analysis`, `/features/content-optimization`（本地规则部分可用） | **仅作功能说明** | SerpApi/DataForSEO 未启用时不能宣传为“实时可用数据工具”；元描述已按实际可用状态改写，外链推广口径必须一致 |

**结论**：SeeO 目前真正可被第三方合理引用的资产集中在 **免费技术审计 + SEO 问题修复指南 + 技术教程**；原 `seo-growth/linkable-assets.md`（2026-08-27）中提出的“免费工具矩阵/AI 数据报告/blog”目前**多数尚未上线**，只能作为路线图建议，不能当作现有资产对外 pitch。

**现有资产待修正项（不计为新增外链）**：
1. 认领 EzToolSet 条目并更正过期定价与 “Backlink analysis Yes” 表述；
2. 联系 GeekChamp 更正评测中 2026-09 旧官网信息（含外链分析可用性宣称）；
3. 维护 AlternativeTo / SoMuch / FinancesOnline / PitchWall 审核状态，按平台规则由 Owner 完成邮箱确认/人工验证。

---

## 三、外链增长计划（B3）— 四类渠道

原则：**先修正已有资产与信息一致性，再提交高相关平台，再做内容型自然引用，最后做社区与数字 PR**。所有渠道只用免费档；任何付费、加速审核、赞助链接均需 Owner 另行决策。

### 渠道 1：SEO 行业内容引用（编辑型收录/横评/资源页）

- 目标页面：`/features/seo-audit`、`/seo-issues/*`、`/guides/how-to-do-a-technical-seo-audit`、`/docs`。
- 方式：通过媒体/博客公开的提交入口或编辑联系渠道，以“免费技术审计 + 可复现的 45 项检查 + 修复复验”为差异化卖点提供免费测试账号/事实清单；不要求固定锚文本，不接受付费链接。
- 已知具体目标：EzToolSet/GeekChamp 条目更正、SEJ/SEL 类行业媒体（仅走编辑/投稿规范，不做付费软文）。learn.g2.com 编辑横评因无 G2 企业 profile 与真实用户评价已移至 E 类暂停（见第四节）。
- 禁止：付费 guest post 网络、批量工具榜单群发、伪造评测、锚文本过度优化。

### 渠道 2：SaaS 产品发现平台

- 方式：仅按各平台公开流程，由 Owner 本人完成注册/邮箱验证/CAPTCHA/真人提交；每个平台使用真实一致的品牌名、官网 URL、功能描述（明确“外链分析/排名数据需 provider 配置”）；不买评论、不刷票、不提交虚假优惠。
- 已有进展：AlternativeTo（审核中）、PitchWall（审核中）、SoMuch（待邮箱确认）、FinancesOnline（待确认）、SaaSHub（注册步骤待 Owner 完成）。
- 新目标：见下表（均经 2026-12-28 公开页面只读验证）。

### 渠道 3：SEO 社区

- 目标社区：Hacker News（Show HN）、Reddit（r/SEO、r/TechSEO，需先满足社区规则与 Karma，禁止直接丢链接）、Indie Hackers（本次访问受 Cloudflare 拦截，需 Owner 确认）。GrowthHackers 当前 HTTP 520 不可用，待恢复后再评估。
- 方式：以“我们如何构建 45 项技术检查与修复复验”“免费 SEO 审计结果观察”等技术/数据讨论出现；先贡献回答再提及产品；回答中引用 `/seo-issues/*` 或教程作为补充阅读，而非以链接为目的。
- 预期结果：主要是 D 类社交曝光与品牌搜索，可能带来少量 C 类 nofollow/ugc 链接；**不把社区发帖计入 A 类引用域**。

### 渠道 4：原创内容与研究

- 现状：尚无原创数据报告、无 newsletter、无 blog；`/seo-issues` 与 `/guides` 是目前唯一的内容资产。
- 计划：
  1. 先用现有 10 个 SEO 问题指南形成可被引用的“问题→检测项→处理顺序”知识库（已有），补上最后更新日期与检测项对应关系（后续站点改动，不在本次范围）；
  2. 用自建爬虫对公开可访问网站做**匿名汇总统计**（不点名、不抓取私有/登录页、遵守 robots），形成季度 “Technical SEO Issues Benchmark”；必须给出样本量、方法、日期；样本不足不发布；
  3. 通过 Qwoted 等专家源平台（免费档；Featured 付费方案为主已暂缓），以 SeeO 创始人/SEO 实操者身份回答记者关于技术审计、canonical、sitemap、索引问题的问题（需 Owner 真实身份署名，不虚构头衔/客户）；
  4. 将原创研究 pitch 给 SEO newsletter / 行业作者，提供可引用图表与数据方法。
- 预期结果：A 类引用域（编辑引用）的最主要长期来源；3–6 个月内逐步累积。

---

## 四、潜在目标状态与渠道分级（BING-SEO-03 复核修订）

**验证方法**：2026-12-28 使用真实 Chrome（只读访问，不提交表单、不注册）与匿名 `curl` GET 复核各站公开页面；被 Cloudflare/验证码拦截的站点**不列为可正常提交**。**复核状态为 2026-12-28 当日观察，平台状态可能随时变化。**

> **口径重申（不得混为一谈）**：
> - **目录页面存在** ≠ 可提交 ≠ 已收录 ≠ 已上线外链。
> - 以下全部为 **Potential Outreach Target（潜在可尝试渠道）**，当前没有任何一个是 **Verified Backlink**。
> - 截至本修订：**已确认高质量引用域 0 个、已确认 dofollow 外链 0 条**；已上线第三方页面仅 EzToolSet（nofollow）、GeekChamp（nofollow）、iTechFAQs（跳转，rel 未确认，不计入）。
> - **Bing Webmaster Tools 真实基线仍 BLOCKED**（无只读导出/API Key，未做估算或补全）。

### A. 已验证真实外链（已上线页面 / 实测链接）

| 第三方页面 | 链接属性（2026-12-28 实测） | 是否计入 A 类高质量引用域 |
|---|---|---|
| https://eztoolset.com/tools/seeo/ | `rel="nofollow noopener"`（`/visit/seeo/` 跳转） | 否（nofollow，自动生成 profile；需认领更正旧信息） |
| https://geekchamp.com/products/seeo/review/ | `rel="noopener nofollow"`；`/go/seeo/` 为 `nofollow sponsored` | 否（nofollow；需联系更正 2026-09 旧信息） |
| https://www.itechfaqs.com/visit/seeo | 302 跳转，收录页与 rel 未能核验 | 否（未确认） |
| AlternativeTo / SoMuch / FinancesOnline / PitchWall（历史台账） | 提交/待审核/待邮箱确认，无已上线链接 | 否（**审核中不写作已获外链**） |

**结论**：A 类高质量引用域 **0**；dofollow 外链 **0**。

### B. 可尝试的免费提交渠道（2026-12-28 仍可免费提交；均需 Owner 操作）

| 平台 | 入口页面 | 费用 | 仍需 Owner 登录 / 人工审核 / 邮箱验证 | 链接属性预期 | 与 SeeO 定位吻合 | 优先级 |
|---|---|---|---|---|---|---|
| SaaSHub | https://www.saashub.com/ | 免费 listing（不购买加推） | 需 Owner 登录 + 邮箱验证码/真人验证；人工审核；本轮 curl 403 Cloudflare、上一轮 Chrome 可达 | 列表/替代关系页，预计 nofollow | 高（SaaS/SEO 目录 + 替代页） | P1 |
| Startup Stash | https://startupstash.com/get-listed/ | 免费 listing（页面：`Apply for a free listing … Can take a few weeks`） | 人工审核；页面要求企业/工作邮箱（需 Owner 决定用哪个邮箱提交） | 目录列表，预计 nofollow | 中 | P2 |
| Alternative.me | https://alternative.me/ | 免费提交 | 需 Owner 注册账号；人工审核；公开 "Submit a Software" 入口 | 替代品目录，预计 nofollow | 中（承接 X alternative 搜索） | P2 |
| Launching Next | https://www.launchingnext.com/submit/ | 免费提交 | 需 Owner 填写提交表单；本轮 curl 403 Cloudflare、上一轮 Chrome 可达 | 发布目录，预计 nofollow | 中 | P2 |
| ToolPilot | https://www.toolpilot.ai/ | 免费档 | 需 Owner 登录提交；本轮 curl 403 验证页、上一轮 Chrome 可达 | AI 工具目录，预计 nofollow | 中低（描述以技术审计为主，不得写未配置的外链/排名数据能力） | P2 |
| AI Tools Directory | https://aitoolsdirectory.com/ | 免费提交（公开页未写明完整规则，提交前由 Owner 登录确认） | 需 Owner 登录/可能人工审核 | 垂直目录，预计 nofollow | 中低 | P3 |
| Uneed | https://www.uneed.best/submit-a-tool | 免费队列（另有付费加速，**只用免费档**） | 需 Owner 登录；社区投票机制（**禁止刷票/假投票**） | 列表 + 推荐流量，预计 nofollow | 中低 | P3 |
| StartupBase | https://startupbase.io/ | 免费 listing（当前规则需 Owner 登录确认） | 需 Owner 登录 | 发布目录，预计 nofollow | 中低 | P3 |
| DevHunt | https://devhunt.org/ | 免费提交（需 Owner 登录/GitHub 确认） | 需 Owner 登录确认 | 开发者工具目录，预计 nofollow | 中（自建爬虫/审计引擎技术向） | P3 |

### C. 需付费或商业合作渠道（本阶段不投入付费）

| 平台 | 入口页面 | 2026-12-28 复核状态 | 处理 |
|---|---|---|---|
| BetaList | https://betalist.com/submissions/new | 提交页当前文案：`drafts your submission and sends you a link to review and pay` | **审核后可能要求付款，不再按普通免费流程对待**；不投入付费，暂缓 |
| Featured | https://featured.com/ | 首页出现 `See plans and pricing` | **付费方案为主**；不投入付费，暂缓 |
| AppSumo Partner | https://sell.appsumo.com/ | 页面 "Free to apply / No upfront costs"，但属商业合作/分成，非免费编辑外链 | 商业决策，本阶段不提交 |

### D. 专业社区曝光渠道（计入 D 类曝光，不计 A 类外链 / 不保证 dofollow）

| 平台 | 入口 | 前置条件 | 链接属性 / 结果预期 | 处理 |
|---|---|---|---|---|
| Hacker News（Show HN） | https://news.ycombinator.com/showhn.html | 需 Owner 账号；遵守 Show HN 指南，对自我推广零容忍 | **社区 UGC/nofollow，仅计 D 类曝光；不得计作高质量 dofollow 外链** | 有真实技术内容（45 项检查/修复复验）时再由 Owner 发布 |
| Qwoted | https://www.qwoted.com/ | 需 Owner 以真实身份注册并署名（页面有 Create Free Account 与 Pricing）；不可编造头衔/客户 | 多为品牌提及/编辑引用，不保证外链 | 免费档尝试，Owner 本人操作 |
| Reddit（r/SEO、r/TechSEO）/ Indie Hackers / StackShare | 需 Owner 登录确认规则 | 需账号历史/Karma，禁止直接丢链接 | UGC/nofollow，仅曝光 | 先参与讨论后引用 `/seo-issues`，不计外链 |

### E. 暂停或低价值渠道（当前不投入）

| 平台 | 2026-12-28 复核状态 | 处理 |
|---|---|---|
| SaaSCity | curl 落地 `https://saascity.io/unavailable?next=%2F`（标题 `Unavailable \| SaaSCity`）；上一轮 Chrome 可见首页 | **当前 Unavailable，不能标记为可正常提交**；暂停，待 Owner 浏览器复核后再评估 |
| GrowthHackers | HTTP 520（空 body）；上一轮 Chrome 可见首页 | **当前服务异常，不能标记为正常可用**；暂停，恢复后也只作 D 类社区曝光 |
| Tiny Startups | 本轮 curl 000 超时；上一轮 Chrome 可达 | **无法确认当前提交能力**；暂停 |
| Fazier | 本轮 curl 000 超时；上一轮 Chrome 可达 | **无法确认当前提交能力**；暂停 |
| Crunchbase | 200（需登录/商业档），以 nofollow 为主 | **不作为当前阶段优先外链目标**（实体识别价值有限，免费档需 Owner 账号） |
| learn.g2.com | 200（编辑横评 `semrush-alternatives`，非自助提交） | 无 G2 企业 profile 与真实用户评价前无法 pitch；不买评论、不造假；暂停 |

**现有收录维护（非新增目标，单独记录）**：

| 网站 | 页面（已验证） | 建议动作 | 优先级 |
|---|---|---|---|
| EzToolSet | https://eztoolset.com/tools/seeo/ ；认领入口 `/vendor/claim/seeo/` | Owner 认领并更正：删除 “Backlink analysis = Yes” 误导项、同步最新定价；保持信息与当前功能可用状态一致 | P1 |
| GeekChamp | https://geekchamp.com/products/seeo/review/ | 联系编辑更正 2026-09 旧官网信息（尤其外链分析宣称），提供当前真实功能清单 | P1 |

**访问受限、未计入“已验证目标”的站点（需 Owner 登录/人工确认，不可当作已确认资源）**：

- G2（`g2.com` 分类/供应商入口在本次只读访问中被拦截或入口 404，需登录确认）、Capterra / GetApp / Software Advice（Cloudflare 拦截）、SourceForge（Cloudflare 拦截）、Product Hunt（提交页 Cloudflare 挑战，需社交登录且 Owner 本人 launch）、Slashdot Software（挑战页）、SoftwareWorld（挑战页）、There's An AI For That（挑战页）、AlternativeTo（首页挑战，但已有提交记录）、Indie Hackers / StackShare / F6S / MicroLaunch / Peerlist / Toolify / Reddit（人机验证或安全拦截）。
- 这些平台在历史台账中有记录，但 2026-12-28 无法完成公开页面验证，故**不列为已验证的 15+ 目标**；Owner 如需推进，应亲自登录核实入口与规则后再执行。

---

## 五、首月与 90 天执行计划（B5）

### 第 1 个月（第 1–30 天）

| 时间 | 动作 | 负责 | 交付物 |
|---|---|---|---|
| 第 1 周 | 冻结基线：Owner 提供 Bing Backlinks/Referring Domains 导出；建立“外链台账 v2”，字段：平台、域名、目标 URL、页面类型、rel 属性、首次提交日、状态、复核日、结果分类（A/B/C/D） | Owner + 执行者 | 基线表（替换 BLOCKED 状态）；修正后的现有 listing 清单 |
| 第 1 周 | EzToolSet 认领 + GeekChamp 更正联系（走页面公开入口/官方邮箱，由 Owner 发送） | Owner | 认领凭证/邮件记录；后续复核 rel 与文案 |
| 第 2 周 | 完成 P1 平台：SaaSHub（需 Owner 登录 + 邮箱验证/真人验证；SaaSCity 当前 Unavailable 已暂停，不列入执行） | Owner | 提交确认截图/状态；台账更新为“审核中” |
| 第 2–3 周 | B 类免费渠道 3–4 个：Startup Stash（企业/工作邮箱 + 人工审核）、Alternative.me（注册 + 人工审核）、Launching Next、ToolPilot；同时检查已有 SoMuch 确认邮件。BetaList 已改为需付费（C 类），不投入 | Owner | 每平台提交记录；无收录不写“已获” |
| 第 3 周 | Qwoted 注册完成（真实身份，免费档），回答 2–3 个 SEO 审计相关选题（Featured 为付费方案为主，暂缓） | Owner | 个人资料页 URL + 回答记录（结果归 D/C 类，除非被媒体引用） |
| 第 4 周 | 发布 1 篇原创技术内容（首选基于 `/seo-issues` 的“技术 SEO 问题排查顺序”更新版或自建爬虫方法说明），同时准备 Show HN 技术稿 | 执行者撰稿，Owner 发布 | 内容 URL（站内）+ Show HN 草稿；不虚构数据 |
| 第 4 周 | 月末复盘：按 A/B/C/D 分类统计，核对 Bing 导出数据，修正目标优先级 | Owner + 执行者 | 首月外链月报 |

**首月目标（可验证口径，非承诺）**：完成 ≥6 个平台提交/维护动作；新增可验证 listing ≥3 个；确认 nofollow 链接 ≥3 条；A 类高质量引用域 ≥0–1（不设虚高承诺）。

### 第 2–3 个月（第 31–90 天）

| 周次 | 动作 | 交付物 |
|---|---|---|
| 第 5–6 周 | 继续 B 类 P3 目录（AI Tools Directory、Uneed、StartupBase、DevHunt），只做与 SeeO 真实定位匹配的；被拒/无响应记录原因后停止跟进。C/E 类（BetaList、Featured、SaaSCity、GrowthHackers、Tiny Startups、Fazier、Crunchbase、learn.g2.com）本阶段不投入 | 提交与结果台账 |
| 第 6 周 | Show HN 发布（若技术稿成熟；仅计 D 类曝光，UGC/nofollow 不计 dofollow 外链）；Reddit 仅在规则允许且账号有真实参与历史时回答，绝不丢链接即走；GrowthHackers 若恢复且可用再考虑参与 2 个真实讨论 | 帖文 URL、曝光数据（D 类） |
| 第 7–8 周 | 产出季度技术 SEO 统计/观察（基于自有爬虫公开数据；样本≥100 个公开页面且方法可复现才发布，否则延后） | 研究报告页（需另立开发任务）+ 方法说明 |
| 第 8–10 周 | 用 Qwoted（免费档）持续回答记者提问；向 3–5 个 SEO 垂直 newsletter/作者 pitch 可引用数据或免费审计工具（不付费） | pitch 记录、被引用/提及记录 |
| 第 10–12 周 | 争取 2–3 个编辑型引用（工具横评/教程补充/资源页）；维护现有 listing 信息一致；复核所有链接是否仍有效及 rel 是否变化 | 90 天外链报告 + 下一季度目标调整 |

**90 天目标（可验证口径）**：累计新增可验证 listing ≥8–10 个；经 Bing WMT 导出与人工复核确认的 A 类有效引用域 ≥2–3 个（若无法达成如实记为 0）；B 类实际链接数量以导出为准；C 类 nofollow 链接 ≥8 条；D 类社区曝光单独统计且不计入外链。

---

## 六、指标与追踪口径（BING-SEO-03 月度追踪）

> 原则：**免费优先，不引入任何付费 SEO 数据平台依赖**。下列指标全部来自 Bing Webmaster Tools 免费导出/界面（解除 BLOCKED 后）+ 人工打开公开页实测 + 站内分析；没有可验证数据时如实记 “无数据 / BLOCKED”，不估算、不补全。当前基线：高质量引用域 **0**、dofollow 外链 **0**、Bing WMT 基线 **BLOCKED**。

| 指标 | 数据来源 | 频率 | 说明 |
|---|---|---|---|
| Referring Domains（引用域总数） | Bing WMT Referring Domains 导出 + 人工复核 | 每月 | 解除 BLOCKED 后建立首月基线；同时记录人工实测能打开的引用域 |
| 新增引用域 / 丢失引用域 | 同上，与上月快照逐域对比 | 每月 | 记录具体域名、变化原因与对应渠道 |
| 实际可访问的 Backlink 数 | Bing WMT Backlinks 导出 + HTTP 抽检（来源页仍可访问、链接仍在） | 每月 | “已提交”“审核中”“目录页面存在”均不计入 |
| 链接属性分类（Dofollow / Nofollow / Sponsored / UGC） | WMT 导出 Link type + 人工查看 rel | 每月 | 四类分别计数，不合并；UGC/社区/赞助不折算为 dofollow |
| 与 SEO 行业相关的引用域 | 人工判定（域名/页面主题是否 SEO、建站、数字营销等） | 每月 | 与无关聚合站/通用目录分开统计；自动生成 profile 不算 A 类 |
| 被引用的目标页面（Target pages） | WMT Backlinks 导出按 Target URL 聚合 | 每月 | 观察深链分布：`/features/seo-audit`、`/seo-issues/*`、`/guides/*`、首页等 |
| 实际推荐流量（Referral） | Vercel Analytics / 站内 `?ref=` 参数（如 `?ref=itechfaqs.com`） | 每月（有可验证数据时） | 无可验证数据时记 “无数据”，不编造访问量 |
| C 类 nofollow 链接数 | WMT 导出 + 人工实测 rel | 每月 | 仅作品牌/发现指标，不计入 A 类 |
| D 类社交曝光明细 | HN/Reddit/社区后台可见数据 + 发帖 URL | 每次发布后 7 天 | 单独统计，不与外链混算 |
| 渠道执行转化 | 内部台账：计划 → 已提交 → 审核通过 → 已上线（附 URL 与 rel 实测） | 每月 | 已提交≠已收录；目录页≠外链 |

---

## 七、风险提示与红线

1. **信息真实性风险**：当前 DataForSEO 未配置、SerpApi 未启用，`/tools/backlink-checker` 与 `/features/backlink-analysis` 已 noindex 且如实说明；任何外链文案若宣称“可直接查外链/实时排名”都属虚假宣传，需立即停止并更正。已上线的 EzToolSet/GeekChamp 旧文案即属此类，应优先修正。
2. **平台审核与身份**：多数目录需邮箱验证码、CAPTCHA、企业邮箱或真人提交，Agent 不代填、不伪造身份、不购买加速审核；审核可能数周至数月，且平台可能拒绝收录。
3. **链接属性预期管理**：目录/社区链接多为 nofollow；Product Hunt、Crunchbase 等以 nofollow 为主。真正能改善“高质量引用域”的是编辑型内容引用与原创研究，周期以月计。
4. **社区规则风险**：Reddit/HN 对自我推广零容忍，违规可能导致账号/域名被拉黑；只做真实技术分享，先贡献后提及。
5. **合规红线**：严禁购买链接、PBN、批量目录群发、自动评论、伪造评价/用户数/融资信息、操纵锚文本、虚假社交账号；不向任何第三方提供 SeeO 账号密码。
6. **数据与隐私**：原创研究只使用公开可访问页面与匿名聚合数据，不绕过登录/付费墙/robots，不发布可识别个人或客户的信息。
7. **阻塞项**：Bing Webmaster Tools 导出缺失导致现状基线无法量化；需 Owner 提供导出文件或只读 API Key 后，本计划中的基线与月度指标才可完整执行。
8. **平台状态漂移**：BetaList 已改为审核后可能付款、Featured 以付费方案为主、SaaSCity/GrowthHackers/Tiny Startups/Fazier 当前不可用或无法确认；每次执行前须重新做只读核验，不能沿用旧计划中的“免费可提交”标签。

---

## 八、附录：本次公开验证记录摘要（2026-12-28）

- 验证工具：本地真实 Chrome（headless CDP，端口 9223）只读访问；未登录、未提交表单。
- 已验证可访问并用于目标表的站点（公开页面 + 标题）：SaaSHub、SaaSCity、Alternative.me、BetaList、Uneed、Startup Stash、Crunchbase、AppSumo Partner、ToolPilot、AI Tools Directory、Launching Next、Tiny Startups、DevHunt、Fazier、StartupBase、Hacker News (Show HN Guidelines)、GrowthHackers、Qwoted、Featured、learn.g2.com、EzToolSet、GeekChamp。
- 验证受限（Cloudflare/人机验证/入口异常，未计入已验证目标）：G2、Capterra、GetApp、Software Advice、SourceForge、Product Hunt、AlternativeTo、Slashdot、SoftwareWorld、TAAFT、Indie Hackers、StackShare、F6S、MicroLaunch、Peerlist、Toolify、Reddit、SaaSworthy（页面标题为空）。
- 未执行的站外动作：注册、登录、提交表单、发送邮件/私信、发布社区帖、购买任何服务、发布站外内容。
- BING-SEO-03 复核对齐：本节状态与 `RELEASE_GATE_REVIEW.md` §7 一致；全部 20 个平台均为潜在 Outreach Target，无 Verified Backlink / 无 dofollow 外链 / 高质量引用域 0；Bing WMT 基线仍 BLOCKED。
