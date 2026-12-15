const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const escapeHtml = (s: unknown = '') => String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

export interface SignalMailInput {
    symbol: string;
    target_user_id?: string | null;
    release_at?: string | null;
}

/** Signal notification. Only the pair is included — entry, TP and SL stay on the dashboard. */
export const buildSignalEmail = (signal: SignalMailInput, siteUrl: string) => {
    const isPrivate = !!signal.target_user_id;
    const releaseAt = signal.release_at ? new Date(signal.release_at) : null;
    const locked = releaseAt && releaseAt.getTime() > Date.now();

    const clock = (timeZone: string, hour12: boolean) =>
        releaseAt ? releaseAt.toLocaleTimeString('en-US', { timeZone, hour: hour12 ? 'numeric' : '2-digit', minute: '2-digit', hour12 }) : '';
    const unlockPkt = clock('Asia/Karachi', true);
    const unlockGmt = clock('UTC', false);

    const subject = `${isPrivate ? 'Private signal' : 'New signal'}: ${signal.symbol}${locked ? ` — unlocks at ${unlockPkt} PKT` : ' is live'}`;

    const html = `
<div style="background:#07090e;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;color:#eef1f6">
  <div style="max-width:480px;margin:0 auto;background:#111620;border:1px solid #3a3115;border-radius:16px;padding:28px">
    <div style="font-size:20px;font-weight:700;margin-bottom:4px">Asian<span style="color:#d4af37">FX</span></div>
    <div style="color:#8b95a7;font-size:13px;margin-bottom:24px">${isPrivate ? 'A private signal was sent to you' : 'A new trading signal was just published'}</div>
    <div style="background:#0c1018;border:1px solid #232a38;border-radius:12px;padding:18px;margin-bottom:20px">
      <div style="font-size:22px;font-weight:800">${escapeHtml(signal.symbol)}</div>
      <div style="color:#8b95a7;font-size:14px;margin-top:8px">
        ${locked ? `⏳ Unlocks at <b style="color:#ffffff">${unlockPkt}</b> Pakistan time (${unlockGmt} GMT)` : '🟢 Live now'}
      </div>
      ${locked ? '<div style="color:#5f6878;font-size:12px;margin-top:6px">Already past this time? The signal is live on your dashboard.</div>' : ''}
    </div>
    <p style="color:#c5cbd6;font-size:14px;line-height:1.6;margin:0 0 22px">
      Open your dashboard to see the Entry, Take Profit and Stop Loss and take the signal.
    </p>
    <a href="${siteUrl}/dashboard" style="display:inline-block;background:#d4af37;color:#111;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">Open dashboard</a>
    <p style="color:#5f6878;font-size:11px;line-height:1.5;margin:28px 0 0">
      Trading involves substantial risk. Signals are not financial advice. You receive this email because you have an AsianFX account.
    </p>
  </div>
</div>`;

    return { subject, html };
};

export const buildComingSoonEmail = (opts: { siteUrl: string; symbol?: string }) => {
    const symbol = opts.symbol ? String(opts.symbol).trim().toUpperCase() : '';
    const subject = symbol ? `Signal coming soon: ${symbol}` : 'Signal coming soon — get ready on AsianFX';
    const pairBlock = symbol
        ? `<div style="background:#0c1018;border:1px solid #232a38;border-radius:12px;padding:18px;margin-bottom:20px">
      <div style="font-size:22px;font-weight:800">${escapeHtml(symbol)}</div>
      <div style="color:#d4af37;font-size:14px;margin-top:8px;font-weight:700">⏳ Coming soon</div>
    </div>`
        : `<div style="background:#0c1018;border:1px solid #232a38;border-radius:12px;padding:18px;margin-bottom:20px">
      <div style="font-size:20px;font-weight:800">New signal incoming</div>
      <div style="color:#d4af37;font-size:14px;margin-top:8px;font-weight:700">⏳ Coming soon — stay ready</div>
    </div>`;

    const html = `
<div style="background:#07090e;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;color:#eef1f6">
  <div style="max-width:480px;margin:0 auto;background:#111620;border:1px solid #3a3115;border-radius:16px;padding:28px">
    <div style="font-size:20px;font-weight:700;margin-bottom:4px">Asian<span style="color:#d4af37">FX</span></div>
    <div style="color:#8b95a7;font-size:13px;margin-bottom:24px">Heads up — a trading signal is coming soon</div>
    ${pairBlock}
    <p style="color:#c5cbd6;font-size:14px;line-height:1.6;margin:0 0 22px">
      Open your dashboard and stay ready. Entry, Take Profit and Stop Loss will appear when the signal goes live.
    </p>
    <a href="${opts.siteUrl}/dashboard" style="display:inline-block;background:#d4af37;color:#111;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">Open dashboard</a>
    <p style="color:#5f6878;font-size:11px;line-height:1.5;margin:28px 0 0">
      Trading involves substantial risk. Signals are not financial advice. You receive this email because you have an AsianFX account.
    </p>
  </div>
</div>`;

    return { subject, html };
};

export const buildFreeCreditEmail = (siteUrl: string, amount: number) => ({
    subject: `Congratulations! You got $${amount} free on AsianFX`,
    html: `
<div style="background:#07090e;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;color:#eef1f6">
  <div style="max-width:480px;margin:0 auto;background:#111620;border:1px solid #3a3115;border-radius:16px;padding:28px">
    <div style="font-size:20px;font-weight:700;margin-bottom:4px">Asian<span style="color:#d4af37">FX</span></div>
    <div style="color:#8b95a7;font-size:13px;margin-bottom:24px">A gift for you</div>
    <div style="background:#0c1018;border:1px solid #232a38;border-radius:12px;padding:18px;margin-bottom:20px;text-align:center">
      <div style="font-size:15px;color:#c5cbd6">🎉 Congratulations!</div>
      <div style="font-size:34px;font-weight:800;color:#d4af37;margin-top:6px">$${amount} FREE</div>
      <div style="font-size:13px;color:#8b95a7;margin-top:6px">has been added to your wallet</div>
    </div>
    <p style="color:#c5cbd6;font-size:14px;line-height:1.6;margin:0 0 22px">
      Your account is now active. Each signal costs $1, so you can take up to ${amount} signals for free.
      Open your dashboard and take your first signal today.
    </p>
    <a href="${siteUrl}/dashboard" style="display:inline-block;background:#d4af37;color:#111;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px">Open dashboard</a>
    <p style="color:#5f6878;font-size:11px;line-height:1.5;margin:28px 0 0">
      Trading involves substantial risk. Signals are not financial advice. You receive this email because you have an AsianFX account.
    </p>
  </div>
</div>`,
});
