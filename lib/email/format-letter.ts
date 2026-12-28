/**
 * Personal-letter email formatter (owner directive 2026-12-21).
 * Formatting only: copy words are never changed. Long paragraphs split
 * at sentence breaks, subheads built from words already in the section,
 * bold/red within limits, grey boxes for offer lists and guarantee,
 * one table button style. Inline styles only, under 90KB.
 *
 * Buyer format guard (2026-12-28, Agency Emails 18-35 reformatted in
 * Resend; 12-17 already sent unreformatted and cannot be changed):
 * every future Agency email rendered here must stay a personal letter
 * with no raw URL visible in the HTML (the link lives only behind the
 * button and the "tap here" text link), a centered #C00000 button
 * labelled "Join the AI Ad Agency Program" (label supplied by the
 * Agency caller), and dark-mode-proof colours: explicit light
 * background and dark text inline on every block, button cell
 * bgcolor + same-colour gradient with white label text, and
 * color-scheme metas, so dark-mode inversion cannot wash out text
 * or the button. Guarded by
 * scripts/certification/test-agency-email-format.mjs (in test:unit).
 */
export function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const P = 'style="margin:0 0 16px;font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.6;color:#1A1A1A"';
const RED = "#C00000";

export function splitParagraph(text: string): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+["']?\s*|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [text];
  const out: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && (current.length + sentence.length > 240 || current.split(/[.!?]/).length > 2)) {
      out.push(current.trim());
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out.length ? out : [text];
}

function button(url: string, label: string, underLine = "Or tap here to get access") {
  const [before, after] = underLine.split("tap here");
  return `<table role="presentation" align="center" cellpadding="0" cellspacing="0" style="margin:8px auto"><tr><td align="center" bgcolor="${RED}" style="background-color:${RED};background-image:linear-gradient(${RED},${RED});border-radius:6px;text-align:center"><a href="${esc(url)}" style="display:inline-block;padding:14px 26px;font-family:Arial,Helvetica,sans-serif;font-size:17px;font-weight:bold;color:#ffffff;text-decoration:none"><span style="color:#ffffff">${esc(label)}</span></a></td></tr></table><p style="margin:0 0 16px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#555555;text-align:center">${esc(before)}<a href="${esc(url)}" style="color:#555555;text-decoration:underline">tap here</a>${esc(after ?? "")}</p>`;
}

export type LetterOptions = {
  greeting?: string;
  paragraphs: string[];
  signOff?: string;
  note?: string;
  paymentUrl: string;
  buttonLabel: string;
  linkMarker?: string; // default [checkout link]
  footerHtml?: string;
  preview?: string;
  subject: string;
};

export function formatLetter(opts: LetterOptions): { html: string; text: string } {
  const marker = opts.linkMarker ?? "[checkout link]";
  // Split paragraphs, keep link marker paragraphs intact.
  const paras: string[] = [];
  for (const p of opts.paragraphs) {
    if (p.includes(marker) || p.length <= 240) paras.push(p);
    else paras.push(...splitParagraph(p));
  }
  if (opts.note) paras.push(opts.note);

  let redUsed = 0;
  let boldBudget = Math.max(1, Math.floor(paras.length / 3));
  const decorate = (text: string, index: number): string => {
    let html = esc(text);
    // Dark red: price/deadline/guarantee/warning, max 2 per email.
    if (redUsed < 2) {
      const price = text.match(/₦[\d,]+(?:\s+instead of\s+₦[\d,]+)?/);
      const deadline = text.match(/(?:Wednesday, 23 December|23 December|ends? (?:today|tonight|soon)|last (?:day|chance|email)|price (?:goes|increases)[^.]*)/i);
      const target = price?.[0] ?? deadline?.[0];
      if (target) {
        html = html.replace(esc(target), `<span style="color:${RED};font-weight:bold">${esc(target)}</span>`);
        redUsed += 1;
        return html;
      }
    }
    // Bold: P.S. line, or a lesson/result sentence, within budget.
    if (boldBudget > 0 && (/^P\.S\./.test(text) || /\b(that is|that's|the lesson|the result|remember|the truth is)\b/i.test(text))) {
      boldBudget -= 1;
      return `<strong>${html}</strong>`;
    }
    void index;
    return html;
  };

  const isOfferIntro = (t: string) => /:\s*$/.test(t.trim()) && /(get|inside|includes|you get|here)/i.test(t);
  const isGuarantee = (t: string) => /guarantee/i.test(t);

  const blocks: string[] = [];
  let buttonsPlaced = 0;
  let sinceSubhead = 0;
  for (let i = 0; i < paras.length; i++) {
    const para = paras[i];
    if (paras.length > 8 && i > 0 && sinceSubhead >= 5) {
      const words = para.replace(marker, "").split(/\s+/).filter(Boolean).slice(0, 5).join(" ").replace(/[,:;.]$/, "");
      if (words.split(/\s+/).length >= 3) {
        blocks.push(`<h2 style="margin:28px 0 12px;font-family:Arial,Helvetica,sans-serif;font-size:19px;font-weight:bold;color:#1A1A1A">${esc(words)}</h2>`);
        sinceSubhead = 0;
      }
    }
    sinceSubhead += 1;

    if (para.includes(marker)) {
      const before = para.split(marker)[0].trim();
      if (before) blocks.push(`<p ${P}>${decorate(before, i)}</p>`);
      blocks.push(button(opts.paymentUrl, opts.buttonLabel, opts.buttonLabel.includes("Agency") ? "Or tap here to join" : "Or tap here to get access"));
      buttonsPlaced += 1;
      continue;
    }
    if (isOfferIntro(para)) {
      blocks.push(`<p ${P}>${decorate(para, i)}</p>`);
      const items: string[] = [];
      let j = i + 1;
      while (j < paras.length && paras[j].length <= 200 && !paras[j].includes(marker) && items.length < 12 && (/^\d+\./.test(paras[j]) || items.length < 6)) {
        items.push(paras[j]);
        j += 1;
      }
      if (items.length >= 2) {
        const lis = items.map((item) => {
          const name = item.split(/[,:—-]/)[0].trim();
          const rest = item.slice(name.length);
          return `<li style="margin:0 0 8px;font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.6;color:#1A1A1A"><strong>${esc(name)}</strong>${esc(rest)}</li>`;
        }).join("");
        blocks.push(`<div style="background:#F5F5F5;border-left:4px solid ${RED};padding:16px;margin:0 0 16px"><ul style="margin:0;padding-left:20px">${lis}</ul></div>`);
        i = j - 1;
        continue;
      }
      continue;
    }
    if (isGuarantee(para)) {
      blocks.push(`<div style="background:#F5F5F5;border-left:4px solid ${RED};padding:16px;margin:0 0 16px"><p ${P}>${decorate(para, i)}</p></div>`);
      continue;
    }
    blocks.push(`<p ${P}>${decorate(para, i)}</p>`);
  }
  if (buttonsPlaced === 0) {
    blocks.push(button(opts.paymentUrl, opts.buttonLabel, opts.buttonLabel.includes("Agency") ? "Or tap here to join" : "Or tap here to get access"));
  } else if (buttonsPlaced === 1) {
    blocks.push(button(opts.paymentUrl, opts.buttonLabel, opts.buttonLabel.includes("Agency") ? "Or tap here to join" : "Or tap here to get access"));
  }

  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(opts.subject)}</title></head>
<body style="margin:0;background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:#1A1A1A">
${opts.preview ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;visibility:hidden;opacity:0">${esc(opts.preview)}</div>` : ""}
<div style="max-width:600px;margin:0 auto;padding:28px 18px;background:#ffffff;text-align:left">
${opts.greeting ? `<p ${P}>${esc(opts.greeting)}</p>` : ""}
${blocks.join("\n")}
${opts.signOff !== undefined ? `<p ${P}>${opts.signOff ? `${esc(opts.signOff)}<br/>` : ""}Bamidele</p>` : ""}
${opts.footerHtml ?? ""}
</div></body></html>`;

  const textParas = paras.map((p) => p.replaceAll(marker, opts.paymentUrl));
  const text = [opts.greeting, ...textParas, opts.signOff ? `${opts.signOff}\nBamidele` : "Bamidele"]
    .filter(Boolean)
    .join("\n\n");
  return { html, text };
}
