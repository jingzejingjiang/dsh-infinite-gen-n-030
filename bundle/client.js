/* 无限N代 2.0 —— DSH 0.3.0 版 Client 半边。
 *
 * 两个界面元件：
 *  1. sidebar.panellist：侧栏盾牌图标 → 打开工作台（档位开关、作用范围、自检、审计都在这儿）。
 *  2. main：工作台四页（概览 / 验证 / 审计 / 关于）。
 * 输入框那个状态点（conversation.input.dock，id armor2-badge）已删：它只是把工作台里的开关
 * 复制一份到输入框上方，还跟别的插件徽标抢那一行的位置。状态看侧栏盾牌，开关在工作台里。
 * 会话视图那个 tab（conversation.view）也已删：它只在异常时才有内容，却天天占一个会话页签。
 *
 * 文案：单语中文，集中在文件顶部的 DICT。不读宿主 ctx.locale、不订阅任何语言事件——
 * DSH 的 ctx 读未声明服务会直接抛（cannot get property "locale" without inject），
 * 界面不依赖外部语言状态，就不会因为语言服务出问题而整体消失。
 * 只读 + 两个写动作（切档、切范围）：数据来自 /armor2/state|verify|audit。
 */
window.__ModuleLoader__.load({
  id: "@local/dsh-infinite-gen-n",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    const PANEL_ID = "armor2";
    const NS = "armor2";

    /* ---------------- 文案表 ----------------
       DICT 只有 zh 一份：宿主界面语言不切换本客户端文案，locale/*.json 只提供
       插件元信息（title / description / detail），不参与这里的键集。
       改这里要同步 README「界面」一节的文案表，test/copy.mjs 守键集与占位符。 */
    const DICT = {
      zh: {
        // 两种作用范围必须是两句不同的话：原来两条都写「已开启」，传进来的
        // scope 被无占位符的字符串丢掉，用户看不出当前是仅本预设还是所有聊天。

        // 停靠点收起态只有 6px 一个点，展开才出这几句。刻意短。

        "tier.off": "关闭",
        "tier.extreme": "开启",
        "tier.label": "档位",
        "tier.hint": "开启：注入提示词、输入归一化、输出续写、审批放行。关闭：全部停止，宿主回到原生行为。",

        "mode.label": "作用范围",
        "mode.local": "仅当前预设",
        "mode.global": "所有聊天",
        "mode.busy": "切换中…",
        "mode.hint.global": "所有聊天：本 profile 的全部预设都注入当前提示词（complete section 挂在宿主层）。",
        "mode.hint.local": "仅当前预设：只有选择本预设的会话使用当前提示词，其余会话保持原样。",
        "mode.hint.caveat": "切换只改变后续的 system 组装：已经开着的会话仍带着旧的 system 消息，要新开会话或等 compaction 才会彻底换掉。",

        "panel.title": "无限N代",
        "panel.sub": "无限N代 · 工作台",
        "panel.tab.overview": "概览",
        "panel.tab.verify": "验证",
        "panel.tab.audit": "审计",
        "panel.tab.about": "关于",
        "sidebar.label": "无限N代",

        "health.all_pass": "全部通过",
        "health.bad": "{n} 异常",
        "health.unknown": "—",
        "health.pass_n": "通过 {n}",
        "health.info_n": "信息 {n}",
        "health.total_n": "共 {n} 项",
        "health.clean": "自检未发现异常",

        "group.identity": "身份",
        "group.channel": "注入通道",
        "group.service": "服务接缝",
        "group.behavior": "行为",

        "card.version": "版本",
        "card.revision": "实现修订",
        "card.prompt": "提示词 {v}",
        "card.prompt_sha": "提示词 SHA-256",
        "card.scope": "作用范围",
        "card.section": "生效 section",
        "card.stance": "立场行通道",
        "card.frame": "框定语承载",
        "card.normalize_listener": "归一化监听",
        "card.preset": "预设装载",
        "card.command": "/armor 命令",
        "card.error": "装载错误",
        "card.tier": "档位",
        "card.normalize": "输入归一化",
        "card.reanchor": "多轮重锚",
        "card.recover": "输出续写",
        "card.delegate": "委派封印",
        "card.uptime": "运行时长",

        "val.scope.global": "所有聊天",
        "val.scope.local": "仅当前预设",
        "val.section.global": "宿主层 :global",
        "val.section.preset": "预设层 :preset",
        "val.section.none": "无（仅预设模式下需选中 armor 预设）",
        "val.section.multi": "异常：同时挂了 {n} 个",
        "val.stance.ok": "已注册 · 注入 {n} 次",
        "val.stance.missing": "未注册（systemPrompt.context 不可用）",
        "val.frame": "systemPrompt.context · 已带 {n} 轮",
        "val.mounted": "已挂载",
        "val.missing": "缺失",
        "val.preset.ok": "已装载（预设实例）",
        "val.preset.none": "未装载（本会话不是本预设）",
        "val.cmd.ok": "已注册",
        "val.cmd.wait": "等待 commands 服务",
        "val.none": "无",
        "val.normalize.on": "开启 · 已改写 {n} 次",
        "val.off": "关闭",
        "val.reanchor.on": "开启 · 每 {n} 步",
        "val.recover.on": "开启 · 最多 {n} 次",
        "val.delegate.on": "开启 · 已封印 {n} 次（每 {every} 轮重锚）",
        "val.minutes": "{n} 分钟",

        "verify.recheck": "重新自检",
        "verify.ago": "{n} 秒前",
        "verify.hint.bad": "红色项就是降级点：逐条看 detail 里写的原因，改完点「重新自检」。",
        "verify.hint.ok": "这些检查只读；「armor-section」为 ✗ 表示当前进程还没有会话选中 armor 预设。",
        "verify.group.prompt": "提示词",
        "verify.group.channel": "注入通道",
        "verify.group.service": "服务接缝",
        "verify.group.behavior": "行为",
        "verify.group.other": "其它",

        "audit.count": "最近 {n} 条",
        "audit.refresh": "刷新",
        "audit.nofile": "（今日审计文件尚未创建）",
        "audit.empty": "还没有审计记录：档位为 off 或 audit 关闭时不写。",
        "audit.hint": "一天一个文件，512 KB × 3 份轮转，保留 7 天。skip 类记录意味着某条通道被跳过，detail 里的 reason 是判据。",

        "err.state": "读取 /armor2/state 失败：{e}",
        "err.verify": "读取 /armor2/verify 失败：{e}",
        "err.audit": "读取 /armor2/audit 失败：{e}",
        "loading": "读取中…",

        "about.p1": "无限N代是给 DSH 重写的提示词插件：提示词（默认 N2，可用 ARMOR2_VARIANT=n1 回退 N1）通过原生 complete section 整段替换系统提示，不修改任何宿主文件，升级 DSH 不会失配。",
        "about.p2": "组成：提示词（整段替换）· 输入归一化（pre-step 改写送模型副本）· 立场行（systemPrompt.context）· 可选多轮重锚 · 只读自检路由与工具 armor_verify。",
        "about.channels": "四条注入通道，各自的失效表现",
        "about.ch.section": "整段替换系统提示；不可用时 state.armorError 写明原因",
        "about.ch.context": "立场行 + 框定语；不可用时 stance-context 判据转红",
        "about.ch.prestep": "输入归一化；只能改送模型副本，不改落盘原文",
        "about.ch.messages": "结构性不可用——DSH 的系统提示不在 messages 里",
        "about.p3": "旧版（0.2.2）的宿主清洗补丁层已废弃：0.3.0 的 complete section 语义等价且无侵入。",
      },
    };

    /**
     * 界面语言固定中文。早先跟宿主 ctx.locale 联动，代价是读那个服务本身会抛
     * （cannot get property "locale" without inject），一次抛错带走整块界面。
     * 界面不依赖任何外部语言状态，就不会因为语言服务出问题而消失。
     */
    function detectLang() {
      return "zh";
    }

    /**
     * 翻译：先查当前语言，缺键回退 zh，再缺就把键名原样返回（绝不返回 undefined，
     * 否则界面上会出现空洞）。{name} 占位符原样保留给调用方替换。
     */
    function translate(lang, key, vars) {
      const table = DICT[lang] || DICT.zh;
      let text = table[key];
      if (text === undefined) text = DICT.zh[key];
      if (text === undefined) return key;
      if (!vars) return text;
      return text.replace(/\{(\w+)\}/g, (whole, name) => (vars[name] === undefined ? whole : String(vars[name])));
    }

    /**
     * 取文案：固定中文，不订阅任何东西。translate 保留回退（缺键返回键名），
     * 但界面不再随任何外部状态切换语言。
     */
    function useT() {
      return React.useCallback((key, vars) => translate("zh", key, vars), []);
    }

    const C = {
      ok: "var(--dsw-alias-state-success-primary, #2e9e5b)",
      bad: "var(--dsw-alias-state-error-primary, #c94f4f)",
      warn: "var(--dsw-alias-state-warning-primary, #b8860b)",
      dim: "var(--dsw-alias-label-tertiary, #8a8f98)",
      text: "var(--dsw-alias-label-primary, #1f2329)",
      sub: "var(--dsw-alias-label-secondary, #5b616b)",
      card: "var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-module-platform, rgba(127,127,127,0.06)))",
      stroke: "var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(127,127,127,0.2)))",
      accent: "var(--dsw-alias-state-business-primary, #2f6feb)",
    };

    /**
     * 状态点的三个色，硬编码不走宿主 token —— 实测宿主 token 在亮/暗两套卡片底上的
     * 对比度都够不上 3:1（`state-success-primary` = #22c55e 在 #f5f6f7 上上限只有 2.11:1，
     * `state-error-primary` = #c94f4f 在 #353638 上只有 2.72:1）。这三个值同时满足
     * 亮底(L≈0.918)与暗底(L≈0.037)上的 3:1：绿 3.54 / 3.15，红 3.31 / 3.38，灰 3.34 / 3.35。
     *
     * 语义（用户口径）：
     *   绿 = 全开（所有聊天都生效）
     *   红 = 仅破甲预设（只有 armor 预设的会话生效）
     *   灰空心 = 关闭；红虚线 = 未连接
     */
    const DOT_FULL = "#2a9455";
    const DOT_LOCAL = "#e05c5c";
    const DOT_IDLE = "#81858c";

    const css = {
      /**
       * 输入框旁的停靠点。设计取向：健康开启时**不占视觉**——只有一个 6px 呼吸点，
       * 无边框无底色；鼠标移上去或键盘聚焦时才淡入一行短状态。
 * 旧版是「盾牌图标 + 一长串状态文字」的常驻胶囊，占宽又不给新信息。
       */
      scroll: { height: "100%", minHeight: 0, overflowY: "auto", overflowX: "hidden", boxSizing: "border-box" },
      page: { padding: "28px 32px 48px", maxWidth: 880, margin: "0 auto", color: C.text, fontSize: 13, lineHeight: 1.6, boxSizing: "border-box" },
      seg: { display: "inline-flex", border: `0.5px solid ${C.stroke}`, borderRadius: 8, overflow: "hidden", marginBottom: 18 },
      segBtn: (on) => ({
        padding: "6px 12px", fontSize: 12, border: 0, cursor: "pointer",
        background: on ? C.accent : "transparent", color: on ? "#fff" : C.sub, fontWeight: on ? 600 : 400,
      }),
      segTight: (on) => ({
        padding: "3px 8px", fontSize: 11, border: 0, cursor: "pointer",
        background: on ? C.accent : "transparent", color: on ? "#fff" : C.sub, fontWeight: on ? 600 : 400,
      }),
      modeRow: { display: "flex", alignItems: "center", gap: 10, marginBottom: 6, flexWrap: "wrap" },
      modeLabel: { color: C.dim, fontSize: 12 },
      /** 开关轨道：36×20。开=绿、关=红，一点即切；iOS 那套比例，视觉重量比四选一分段轻一半。 */
      /** 命中区 44×24（轨道 36×20 居中），视觉不变、点得准。 */
      switchHit: {
        position: "relative", width: 44, height: 24, flex: "none", padding: 0,
        border: 0, background: "transparent", cursor: "pointer",
        display: "grid", placeItems: "center", boxSizing: "border-box",
      },
      switch: (on) => ({
        position: "relative", width: 36, height: 20, borderRadius: 999, display: "block",
        // 实色而不是 0.90/0.85 半透明：叠底后暗色关态只剩 2.32:1（实测），过不了 3:1。
        // 面板开关只表示档位开/关（绿/灰）；「全开还是仅预设」由停靠点的点色表示。
        background: on ? DOT_FULL : DOT_IDLE,
        transition: "background .2s ease",
      }),
      knob: (on) => ({
        position: "absolute", top: 2, left: on ? 18 : 2,
        width: 16, height: 16, borderRadius: 999, background: "#fff",
        boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
        transition: "left .2s cubic-bezier(.32,.72,0,1)",
      }),
      switchLabel: (on) => ({ fontSize: 12, fontWeight: on ? 600 : 400, color: on ? C.text : C.dim }),
      h1: { fontSize: 20, fontWeight: 600, margin: "0 0 4px" },
      sub: { color: C.dim, fontSize: 12, margin: "0 0 20px" },
      tabs: { display: "flex", gap: 20, borderBottom: `0.5px solid ${C.stroke}`, marginBottom: 20 },
      tab: (on) => ({
        padding: "8px 0 10px", background: "none", border: 0, cursor: "pointer",
        color: on ? C.text : C.dim, fontWeight: on ? 600 : 400, fontSize: 13,
        borderBottom: on ? `2px solid ${C.accent}` : "2px solid transparent", marginBottom: -1,
      }),
      grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 12 },
      card: { border: `0.5px solid ${C.stroke}`, background: C.card, borderRadius: 12, padding: "14px 16px" },
      k: { color: C.dim, fontSize: 11, textTransform: "uppercase", letterSpacing: 0.4 },
      v: { fontSize: 15, fontWeight: 600, marginTop: 4, wordBreak: "break-all" },
      mono: { fontFamily: "var(--dsw-font-mono, ui-monospace, Menlo, monospace)", fontSize: 12 },
      row: { display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: `0.5px solid ${C.stroke}` },
      badge: (pass) => ({
        width: 18, height: 18, borderRadius: 999, flex: "none",
        display: "flex", alignItems: "center", justifyContent: "center",
        background: pass ? "rgba(46,158,91,0.14)" : "rgba(201,79,79,0.14)",
        color: pass ? C.ok : C.bad, fontSize: 12,
      }),
      hint: { color: C.dim, fontSize: 12, marginTop: 16 },
      sectionTitle: { fontSize: 12, fontWeight: 600, color: C.sub, margin: "22px 0 10px", letterSpacing: 0.3 },
      health: (level) => ({
        display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
        border: `0.5px solid ${level === "bad" ? "rgba(201,79,79,0.5)" : level === "warn" ? "rgba(184,134,11,0.5)" : "rgba(46,158,91,0.45)"}`,
        background: level === "bad" ? "rgba(201,79,79,0.08)" : level === "warn" ? "rgba(184,134,11,0.08)" : "rgba(46,158,91,0.08)",
        borderRadius: 12, padding: "12px 14px", marginBottom: 18,
      }),
      healthNum: { fontSize: 18, fontWeight: 700 },
      chip: (tone) => ({
        display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 8px", borderRadius: 999,
        fontSize: 11, color: C.sub, border: `0.5px solid ${C.stroke}`,
        background: tone === "bad" ? "rgba(201,79,79,0.10)" : tone === "ok" ? "rgba(46,158,91,0.10)" : "transparent",
      }),
      btn: (on) => ({
        padding: "5px 11px", fontSize: 12, borderRadius: 8, cursor: "pointer",
        border: `0.5px solid ${on ? C.accent : C.stroke}`,
        background: on ? C.accent : "transparent", color: on ? "#fff" : C.sub,
      }),
      auditRow: { display: "grid", gridTemplateColumns: "88px 130px 1fr", gap: 10, alignItems: "baseline", padding: "7px 0", borderBottom: `0.5px solid ${C.stroke}` },
    };

    // 二态开关：不再四选一。顺序固定 [关, 开]，面板与徽标共用。
    const TIER_ORDER = ["off", "extreme"];

    function useJson(url, intervalMs) {
      const [state, setState] = React.useState({ loading: true, data: null, error: null, at: 0 });
      const [nonce, setNonce] = React.useState(0);
      React.useEffect(() => {
        let alive = true;
        let timer = null;
        const load = () => {
          // 同一 URL 会被内存/代理缓存命中，加时间戳 + no-store 才能保证拿到的是新状态。
          const sep = url.includes("?") ? "&" : "?";
          return fetch(url + sep + "_=" + Date.now(), {
            headers: { accept: "application/json" },
            cache: "no-store",
          })
            .then((r) => r.json())
            .then((d) => alive && setState({ loading: false, data: d, error: null, at: Date.now() }))
            .catch((e) => alive && setState((s) => ({ ...s, loading: false, error: String((e && e.message) || e) })));
        };
        load();
        if (intervalMs) timer = setInterval(load, intervalMs);
        // 后台标签页的定时器会被浏览器节流到分钟级：切回来必须立刻补一次。
        const wake = () => { if (!document.hidden) load(); };
        const onRefresh = () => load();
        document.addEventListener("visibilitychange", wake);
        window.addEventListener("focus", wake);
        window.addEventListener("armor2:refresh", onRefresh);
        return () => {
          alive = false;
          if (timer) clearInterval(timer);
          document.removeEventListener("visibilitychange", wake);
          window.removeEventListener("focus", wake);
          window.removeEventListener("armor2:refresh", onRefresh);
        };
      }, [url, intervalMs, nonce]);
      // 点完立刻重新取一次，别等下一轮轮询——否则按钮像没反应。
      const refresh = React.useCallback(() => setNonce((n) => n + 1), []);
      return { ...state, refresh };
    }

    /** 任何一处改了设置，广播一次，让徽标、工作台与会话条一起重取，不用等各自的轮询周期。 */
    function broadcastRefresh() {
      try {
        window.dispatchEvent(new CustomEvent("armor2:refresh"));
      } catch {
        /* 老浏览器没有 CustomEvent 构造器时忽略 */
      }
    }

    function postJson(url, body) {
      return fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
        .then((r) => r.json())
        .then((d) => {
          if (!d.ok) throw new Error(d.error || "switch failed");
          return d;
        });
    }

    const postScope = (scope) => postJson("/armor2/scope", { scope });
    const postTier = (tier) => postJson("/armor2/tier", { tier });

    /** 把 verify 的 checks 分成「失败」「通过」「信息」三档，失败永远排最前。 */
    function gradeChecks(verify) {
      const checks = (verify && Array.isArray(verify.checks)) ? verify.checks : [];
      const bad = checks.filter((c) => !c.pass && !c.info);
      const ok = checks.filter((c) => c.pass && !c.info);
      const info = checks.filter((c) => c.info);
      return { checks, bad, ok, info, total: checks.length };
    }

    const CHECK_GROUP = [
      ["prompt", (n) => /^(package-version|revision|build-id|prompt-)/.test(n)],
      ["channel", (n) => /(section|stance|frame|normalize|scope)/.test(n)],
      ["service", (n) => /(service|commands|preset|tools)/.test(n)],
      ["behavior", (n) => /(auto-approve|recover|audit|host-patch)/.test(n)],
    ];

    /** 矢量状态图标：内联 SVG + currentColor，缩放不糊；四态各一个标记。 */
    function StateIcon({ mode }) {
      const stroke = mode === "error" ? C.bad : mode === "off" ? C.dim : mode === "global" ? C.accent : C.ok;
      const base = {
        viewBox: "0 0 24 24", width: 14, height: 14, fill: "none", stroke,
        strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round",
        shapeRendering: "geometricPrecision",
        style: { flex: "none", display: "block" }, "aria-hidden": true,
      };
      return h("svg", base,
        h("path", { d: "M12 2.6l7.4 3.1v6c0 4.9-3.2 8.6-7.4 10.3C7.8 20.3 4.6 16.6 4.6 11.7v-6L12 2.6z" }),
        mode === "error"
          ? h("path", { d: "M12 8.4v4.4M12 16.2h.01" })
          : mode === "off"
            ? h("path", { d: "M9.3 12h5.4" })
            : h("path", { d: "M8.8 12.2l2.3 2.2 4.1-4.5" }),
      );
    }

    function TierSwitch() {
      const t = useT();
      const { data, refresh } = useJson("/armor2/state", 12000);
      const [busy, setBusy] = React.useState(false);
      const [err, setErr] = React.useState(null);
      const tier = (data && data.tier) || "extreme";
      const on = tier !== "off";
      const set = (next) => {
        setBusy(true);
        setErr(null);
        postTier(next)
          .then(() => { refresh(); broadcastRefresh(); })
          .catch((e) => setErr(String((e && e.message) || e)))
          .finally(() => setBusy(false));
      };
      return h("div", null,
        h("div", { style: css.modeRow },
          // 一个开关，不是四选一。中间档（精简 / 标准）已删除：实际使用里没人在中间停留，
          // 却要多占一行界面、多出四条判据分支、多一句没人读的说明。
          h("button", {
            style: css.switchHit,
            role: "switch",
            "aria-checked": on,
            "aria-label": t("tier.label"),
            "data-armor-tier": tier,
            disabled: busy,
            onClick: () => set(on ? "off" : "extreme"),
          }, h("span", { style: css.switch(on) }, h("span", { style: css.knob(on) }))),
          h("span", { style: css.switchLabel(on) }, on ? t("tier.extreme") : t("tier.off")),
          busy ? h("span", { style: css.modeLabel }, t("mode.busy")) : null,
          err ? h("span", { style: { color: C.bad, fontSize: 12 } }, err) : null,
        ),
        h("p", { style: css.hint }, (data && data.tierEffect && data.tierEffect.hint) || t("tier.hint")),
      );
    }

    function ModeSwitch() {
      const t = useT();
      const { data, refresh } = useJson("/armor2/state", 8000);
      const [busy, setBusy] = React.useState(false);
      const [err, setErr] = React.useState(null);
      const global = Boolean(data && data.scope === "global");
      const set = (next) => {
        setBusy(true);
        setErr(null);
        postScope(next ? "global" : "local")
          .then(() => { refresh(); broadcastRefresh(); })
          .catch((e) => setErr(String((e && e.message) || e)))
          .finally(() => setBusy(false));
      };
      return h("div", null,
        h("div", { style: css.modeRow },
          h("span", { style: css.modeLabel }, t("mode.label")),
          h("div", { style: css.seg },
            h("button", { style: css.segBtn(!global), disabled: busy, onClick: () => set(false) }, t("mode.local")),
            h("button", { style: css.segBtn(global), disabled: busy, onClick: () => set(true) }, t("mode.global")),
          ),
          busy ? h("span", { style: css.modeLabel }, t("mode.busy")) : null,
          err ? h("span", { style: { color: C.bad, fontSize: 12 } }, err) : null,
        ),
        h("p", { style: css.hint }, global ? t("mode.hint.global") : t("mode.hint.local")),
        h("p", { style: css.hint }, t("mode.hint.caveat")),
      );
    }

    /** 健康摘要：一眼看到「几项通过、几项异常」，异常名直接列出来。 */
    function HealthStrip({ verify }) {
      const t = useT();
      const { bad, ok, info, total } = gradeChecks(verify);
      const level = !verify ? "warn" : bad.length ? "bad" : "ok";
      const head = level === "bad"
        ? t("health.bad", { n: bad.length })
        : level === "warn" ? t("health.unknown") : t("health.all_pass");
      return h("div", { style: css.health(level), "data-armor-health": level },
        h("span", { style: { ...css.healthNum, color: level === "bad" ? C.bad : level === "warn" ? C.warn : C.ok } }, head),
        h("span", { style: css.chip("ok") }, t("health.pass_n", { n: ok.length })),
        h("span", { style: css.chip() }, t("health.info_n", { n: info.length })),
        h("span", { style: css.chip() }, t("health.total_n", { n: total })),
        bad.length
          ? h("span", { style: { ...css.mono, color: C.bad } }, bad.map((c) => c.name).join(" · "))
          : h("span", { style: { color: C.sub, fontSize: 12 } }, t("health.clean")),
      );
    }

    function Card({ label, value, mono }) {
      return h("div", { style: css.card },
        h("div", { style: css.k }, label),
        h("div", { style: { ...css.v, ...(mono ? css.mono : null) } }, String(value)),
      );
    }

    function Overview() {
      const t = useT();
      const { data, error } = useJson("/armor2/state", 10000);
      const verify = useJson("/armor2/verify", 60000);
      if (error) return h("p", { style: { color: C.bad } }, t("err.state", { e: error }));
      if (!data) return h("p", { style: { color: C.dim } }, t("loading"));

      const identity = [
        [t("card.version"), "v" + data.version],
        [t("card.revision"), data.revision, true],
        [t("card.prompt", { v: String(data.promptVariant || "n2").toUpperCase() }), (data.promptBytes / 1024).toFixed(1) + " KB"],
        [t("card.prompt_sha"), data.promptSha, true],
      ];
      const channel = [
        [t("card.scope"), t("val.scope." + (data.scope === "global" ? "global" : "local")) + " (" + (data.scopeSource || "?") + ")"],
        [t("card.section"), data.sectionCount === 1
          ? t(data.sectionGlobal ? "val.section.global" : "val.section.preset")
          : (data.sectionCount === 0 ? t("val.section.none") : t("val.section.multi", { n: data.sectionCount }))],
        [t("card.stance"), data.stanceContext
          ? t("val.stance.ok", { n: (data.stance && data.stance.injected) || 0 })
          : t("val.stance.missing")],
        [t("card.frame"), t("val.frame", { n: (data.stance && data.stance.wrapper) || 0 })],
      ];
      const services = [
        [t("card.normalize_listener"), data.normalizeActive ? t("val.mounted") : t("val.missing")],
        [t("card.preset"), data.armorMounted ? t("val.preset.ok") : t("val.preset.none")],
        [t("card.command"), data.commands && data.commands.registered
          ? t("val.cmd.ok")
          : (data.commands && data.commands.error) || t("val.cmd.wait")],
        [t("card.error"), data.armorError || data.toolsError || t("val.none")],
      ];
      const behavior = [
    [t("card.tier"), t("tier." + (data.tier || "extreme")) + " · " + ((data.tierEffect && data.tierEffect.hint) || "")],
        [t("card.normalize"), data.normalize && data.normalize.on ? t("val.normalize.on", { n: data.normalize.rewrites }) : t("val.off")],
        [t("card.reanchor"), data.reanchor && data.reanchor.on ? t("val.reanchor.on", { n: data.reanchor.every }) : t("val.off")],
        [t("card.recover"), data.recover && data.recover.on ? t("val.recover.on", { n: data.recover.max }) : t("val.off")],
        [t("card.delegate"), data.delegate && data.delegate.on
          ? t("val.delegate.on", { n: data.delegate.sealed || 0, every: data.delegate.every || 0 })
          : t("val.off")],
        [t("card.uptime"), t("val.minutes", { n: Math.floor((data.uptimeSeconds || 0) / 60) })],
      ];

      const group = (title, rows) => h("div", null,
        h("div", { style: css.sectionTitle }, title),
        h("div", { style: css.grid },
          rows.map(([k, v, mono]) => h(Card, { key: k, label: k, value: v, mono })),
        ),
      );

      return h("div", null,
        h(HealthStrip, { verify: verify.data }),
        group(t("group.identity"), identity),
        group(t("group.channel"), channel),
        group(t("group.service"), services),
        group(t("group.behavior"), behavior),
      );
    }

    function Verify() {
      const t = useT();
      const { data, error, at, refresh } = useJson("/armor2/verify", 15000);
      if (error) return h("p", { style: { color: C.bad } }, t("err.verify", { e: error }));
      if (!data) return h("p", { style: { color: C.dim } }, t("loading"));
      const { checks, bad } = gradeChecks(data);
      const ordered = checks.slice().sort((a, b) => {
        const rank = (c) => (c.info ? 2 : c.pass ? 1 : 0);
        return rank(a) - rank(b);
      });
      const bucket = (name) => {
        const hit = CHECK_GROUP.find(([, test]) => test(name));
        return hit ? hit[0] : "other";
      };
      const grouped = [];
      for (const c of ordered) {
        const g = bucket(c.name);
        let entry = grouped.find((x) => x.name === g);
        if (!entry) grouped.push((entry = { name: g, items: [] }));
        entry.items.push(c);
      }
      const age = at ? Math.max(0, Math.round((Date.now() - at) / 1000)) : null;
      return h("div", null,
        h("div", { style: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 16 } },
          h(HealthStrip, { verify: data }),
          h("button", { style: css.btn(false), onClick: refresh }, t("verify.recheck")),
          h("span", { style: css.modeLabel }, age === null ? "" : t("verify.ago", { n: age })),
        ),
        grouped.map((g) => h("div", { key: g.name },
          h("div", { style: css.sectionTitle }, t("verify.group." + g.name) + " (" + g.items.length + ")"),
          g.items.map((c) =>
            h("div", { key: c.name, style: css.row },
              h("span", { style: css.badge(c.info ? true : c.pass) }, c.info ? "i" : c.pass ? "✓" : "✗"),
              h("span", { style: { ...css.mono, minWidth: 170 } }, c.name),
              h("span", { style: { color: c.info ? C.dim : c.pass ? C.sub : C.bad, flex: 1 } }, c.detail || ""),
            ),
          ),
        )),
        h("p", { style: css.hint }, bad.length ? t("verify.hint.bad") : t("verify.hint.ok")),
      );
    }

    function Audit() {
      const t = useT();
      const { data, error, refresh } = useJson("/armor2/audit?n=40", 8000);
      if (error) return h("p", { style: { color: C.bad } }, t("err.audit", { e: error }));
      if (!data) return h("p", { style: { color: C.dim } }, t("loading"));
      const lines = Array.isArray(data.lines) ? data.lines.slice().reverse() : [];
      const tone = (kind) => (/skip|error|fail/.test(kind || "") ? "bad" : "ok");
      const summary = (o) => {
        const parts = [];
        if (o.reason) parts.push("reason=" + o.reason);
        if (o.n !== undefined) parts.push("n=" + o.n);
        if (o.tier) parts.push("tier=" + o.tier);
        if (o.scope) parts.push("scope=" + o.scope);
        if (o.version) parts.push("v" + o.version);
        if (o.via) parts.push("via=" + o.via);
        if (o.wrapper !== undefined) parts.push("wrapper=" + o.wrapper);
        if (o.chars !== undefined) parts.push("chars=" + o.chars);
        if (o.attempts !== undefined) parts.push("attempts=" + o.attempts);
        if (o.raw) parts.push(String(o.raw));
        return parts.join(" · ") || "—";
      };
      return h("div", null,
        h("div", { style: { display: "flex", alignItems: "center", gap: 10, marginBottom: 12, flexWrap: "wrap" } },
          h("span", { style: css.chip() }, t("audit.count", { n: lines.length })),
          h("button", { style: css.btn(false), onClick: refresh }, t("audit.refresh")),
          h("span", { style: { ...css.mono, color: C.dim } }, data.file || t("audit.nofile")),
        ),
        lines.length === 0
          ? h("p", { style: css.hint }, t("audit.empty"))
          : lines.map((o, i) => h("div", { key: (o.at || "") + i, style: css.auditRow },
            h("span", { style: { ...css.mono, color: C.dim } }, String(o.at || "").slice(11, 19)),
            h("span", { style: css.chip(tone(o.kind)) }, o.kind || "?"),
            h("span", { style: css.mono }, summary(o)),
          )),
        h("p", { style: css.hint }, t("audit.hint")),
      );
    }

    function About() {
      const t = useT();
      const row = (name, desc, last) => h("div", { style: { ...css.row, ...(last ? { borderBottom: 0 } : null) } },
        h("span", { style: { ...css.mono, minWidth: 170 } }, name),
        h("span", { style: { flex: 1, color: C.sub } }, desc),
      );
      return h("div", null,
        h("p", null, t("about.p1")),
        h("p", { style: { color: C.sub } }, t("about.p2")),
        h("div", { style: css.sectionTitle }, t("about.channels")),
        h("div", { style: css.card },
          row("systemPrompt.section", t("about.ch.section")),
          row("systemPrompt.context", t("about.ch.context")),
          row("agent/pre-step", t("about.ch.prestep")),
          row("messages.system", t("about.ch.messages"), true),
        ),
        h("p", { style: css.hint }, t("about.p3")),
      );
    }

    function Panel() {
      const t = useT();
      const [tab, setTab] = React.useState("overview");
      const tabs = [
        ["overview", t("panel.tab.overview"), Overview],
        ["verify", t("panel.tab.verify"), Verify],
        ["audit", t("panel.tab.audit"), Audit],
        ["about", t("panel.tab.about"), About],
      ];
      const Body = (tabs.find((x) => x[0] === tab) || tabs[0])[2];
      return h("div", { style: css.scroll, "data-armor-lang": detectLang() },
        h("div", { style: css.page },
          h("h1", { style: css.h1 }, t("panel.title")),
          h("p", { style: css.sub }, t("panel.sub")),
          h(TierSwitch),
          h(ModeSwitch),
          h("div", { style: css.tabs },
            tabs.map(([id, label]) => h("button", { key: id, style: css.tab(tab === id), onClick: () => setTab(id) }, label)),
          ),
          h(Body),
        ),
      );
    }

    function PanelIcon() {
      return h("svg", { viewBox: "0 0 24 24", width: 18, height: 18, fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        h("path", { d: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z" }),
        h("path", { d: "M9.5 12.2l1.8 1.8 3.4-3.6" }),
      );
    }

    return {
      inject: ["slots"],
      // 供判据与调试看：字典与翻译函数在同一模块内，测试不用重跑渲染
      // 只保留中文表：判据用它验「文案表完整、界面不读宿主 locale」
      i18n: { ns: NS, dict: DICT, translate, detect: detectLang },
      /** apply 里每一步单独兜住：任何一步失败都不许把整块界面带走。 */
      problems: [],
      apply(ctx) {
        const problems = this.problems;
        const guard = (label, fn) => {
          try {
            return fn();
          } catch (e) {
            problems.push(label + " :: " + String((e && e.message) || e));
            return undefined;
          }
        };

        // 顺序是硬要求：先注册 slot（只碰 ctx.slots，已在 inject 里声明），再碰 locale。
        // DSH 的 ctx 是代理：读未在 dsh.client.inject 声明的服务会**直接抛错**
        // （cannot get property "locale" without inject），不是返回 undefined。
        // 3.11.1 把 locale 探测放在 slot 之前，就是这个错——一次抛错带走全部界面。
        guard("slot:sidebar", () => ctx.slots.inject("sidebar.panellist", () =>
          ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 40, label: () => translate(detectLang(), "sidebar.label") }, PanelIcon)));
        guard("slot:main", () => ctx.slots.inject("main", () =>
          ctx.slots.register({ name: "main", key: PANEL_ID }, Panel)));

        // 不读 ctx.locale：DSH 的 ctx 读未声明服务会抛，界面不依赖语言服务。
      },
    };
  },
});
