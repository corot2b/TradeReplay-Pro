// WaveTrend Step Filter (波段过滤器 - 三色超买超卖)
// Wickline community script by gpu7825-arch, shared under the MIT license.
// Discussion, updates and likes: https://github.com/keptaduona/wickline/issues/61

// 波段过滤器 (guo自用版 - 纯净阶梯与三色超买超卖版)
indicator('波段过滤器 (guo自用版)', { overlay: false });

(() => {
    // ==========================================
    // 1. 输入参数
    // ==========================================
    const pt_len = input('波段通道长度', 10, { min: 1 });
    const sm_len = input('波段平滑长度', 21, { min: 1 });

    const ob_lvl = 40.0;
    const os_lvl = -40.0;
    const len    = close.length;

    // ==========================================
    // 2. 核心数学算法
    // ==========================================
    const ap = new Array(len);
    for (let i = 0; i < len; i++) {
        ap[i] = (high[i] + low[i] + close[i]) / 3;
    }

    const esa  = ta.ema(ap, pt_len);
    const diff = new Array(len);
    for (let i = 0; i < len; i++) {
        diff[i] = Math.abs(ap[i] - esa[i]);
    }
    const d = ta.ema(diff, pt_len);

    const ci = new Array(len);
    for (let i = 0; i < len; i++) {
        ci[i] = (d[i] !== 0 && !isNaN(d[i])) ? (ap[i] - esa[i]) / (0.015 * d[i]) : 0;
    }
    const wt1 = ta.ema(ci, sm_len);

    // ==========================================
    // 3. 构造方正台阶线，并让三色能量块 100% 锁定台阶高度
    // ==========================================
    const wt1_step = new Array(len);

    // 超买三色顶边
    const ob_r_top = new Array(len).fill(NaN);
    const ob_y_top = new Array(len).fill(NaN);
    const ob_b_top = new Array(len).fill(NaN);

    // 超卖三色底边
    const os_g_bot = new Array(len).fill(NaN);
    const os_y_bot = new Array(len).fill(NaN);
    const os_b_bot = new Array(len).fill(NaN);

    let hold_val = NaN;

    for (let i = 0; i < len; i++) {
        const val = wt1[i];
        if (isNaN(val)) {
            wt1_step[i] = NaN;
            continue;
        }

        const clamped = Math.max(-50.0, Math.min(50.0, val));

        // 阶梯高度保持
        if (i % 2 === 0 || i === len - 1 || isNaN(hold_val)) {
            hold_val = clamped;
        }
        const step_h = hold_val;
        wt1_step[i] = step_h;

        // 超买区间颜色分层
        if (step_h > ob_lvl) {
            ob_r_top[i] = step_h;
            if (val >= 71.0) {
                ob_b_top[i] = step_h;
            } else if (val >= 61.0) {
                ob_y_top[i] = step_h;
            }
        }

        // 超卖区间颜色分层
        if (step_h < os_lvl) {
            os_g_bot[i] = step_h;
            if (val <= -71.0) {
                os_b_bot[i] = step_h;
            } else if (val <= -61.0) {
                os_y_bot[i] = step_h;
            }
        }
    }

    // ==========================================
    // 4. 视窗留白与基准线
    // ==========================================
    plot(new Array(len).fill(62),  { title: 'TopPad', color: 'rgba(0,0,0,0)' });
    plot(new Array(len).fill(-62), { title: 'BotPad', color: 'rgba(0,0,0,0)' });

    plot(new Array(len).fill(0), { title: '零轴', color: 'rgba(120, 123, 134, 0.25)' });
    const p_ob = plot(new Array(len).fill(ob_lvl), { title: '超买线', color: 'rgba(255, 82, 82, 0.6)' });
    const p_os = plot(new Array(len).fill(os_lvl), { title: '超卖线', color: 'rgba(0, 230, 118, 0.6)' });

    // ==========================================
    // 5. 渲染三色能量块 + 核心阶梯灰线
    // ==========================================
    const p_ob_r = plot(ob_r_top, { title: 'OB_R', color: 'rgba(0,0,0,0)' });
    const p_ob_y = plot(ob_y_top, { title: 'OB_Y', color: 'rgba(0,0,0,0)' });
    const p_ob_b = plot(ob_b_top, { title: 'OB_B', color: 'rgba(0,0,0,0)' });

    fill(p_ob, p_ob_r, { color: 'rgba(255, 82, 82, 0.85)' });
    fill(p_ob, p_ob_y, { color: 'rgba(255, 179, 0, 0.95)' });
    fill(p_ob, p_ob_b, { color: 'rgba(41, 121, 255, 0.95)' });

    const p_os_g = plot(os_g_bot, { title: 'OS_G', color: 'rgba(0,0,0,0)' });
    const p_os_y = plot(os_y_bot, { title: 'OS_Y', color: 'rgba(0,0,0,0)' });
    const p_os_b = plot(os_b_bot, { title: 'OS_B', color: 'rgba(0,0,0,0)' });

    fill(p_os, p_os_g, { color: 'rgba(0, 230, 118, 0.85)' });
    fill(p_os, p_os_y, { color: 'rgba(255, 179, 0, 0.95)' });
    fill(p_os, p_os_b, { color: 'rgba(41, 121, 255, 0.95)' });

    // 核心台阶灰线压边
    plot(wt1_step, { title: '波段核心线', color: '#5d606b', linewidth: 1.8 });

    // ==========================================
    // 6. 超买超卖报警条件导出 (供右上角警报功能调用)
    // ==========================================
    const ob_arr = new Array(len).fill(ob_lvl);
    const os_arr = new Array(len).fill(os_lvl);
    const cross_ob = ta.crossover(wt1, ob_arr);
    const cross_os = ta.crossunder(wt1, os_arr);
})();
