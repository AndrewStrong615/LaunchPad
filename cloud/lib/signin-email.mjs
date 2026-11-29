// The sign-in email: a 6-digit code and a one-tap link (lib/signin.mjs sends it).
//
// Written for email apps, not browsers: tables for layout, inline styles,
// no web fonts or SVG. Gmail, Outlook and Apple Mail each read it; a <style>
// block adds dark mode where the app supports it (Apple Mail, iOS Mail,
// Outlook) and Outlook.com's own dark mode hooks ([data-ogsc]/[data-ogsb]).
// Gmail's apps darken it themselves. The logo is a hosted PNG next to the
// name in text, so the email still reads when pictures are blocked.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
// Long-hand font styles: some email apps drop the `font:` shorthand.
const f = (size, line, weight) => `font-family:${FONT};font-size:${size}px;line-height:${line}px;mso-line-height-rule:exactly;font-weight:${weight}`;

// Light colors come from the app's own (dashboard/board.css); dark ones too.
const L = { bg: '#f3f3f2', card: '#ffffff', line: '#e6e6e3', ink: '#111111', ink2: '#3d3d3b', muted: '#6f6f6b', well: '#f6f6f5', btn: '#1a1a19', btnInk: '#ffffff' };
const D = { bg: '#0b0b0b', card: '#161615', line: '#2a2a28', ink: '#f2f2f0', ink2: '#cfcfcc', muted: '#8e8e8a', well: '#0f0f0e', btn: '#ededeb', btnInk: '#111111' };

export function signInEmail({ code, link, minutes, publicUrl }) {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  const site = String(publicUrl || '').replace(/\/+$/, '');
  const host = site.replace(/^https?:\/\//, '');
  const subject = `${spaced} is your Liftoff sign-in code`;
  const preheader = `It works once, for ${minutes} minutes. Didn’t ask for it? Ignore this email.`;

  const text = [
    `Your Liftoff sign-in code: ${spaced}`,
    '',
    `Enter it on the sign-in page. It works once, for ${minutes} minutes.`,
    '',
    'Or sign in with this link:',
    link,
    '',
    'Didn’t ask for this? Ignore this email. Nobody can sign in without the code.',
    '',
    `Liftoff Cloud · ${host}`,
  ].join('\n');

  const dark = `
    .bg{background:${D.bg}!important}
    .card{background:${D.card}!important;border-color:${D.line}!important}
    .ink{color:${D.ink}!important}
    .ink2{color:${D.ink2}!important}
    .muted{color:${D.muted}!important}
    .well{background:${D.well}!important;border-color:${D.line}!important}
    .rule{border-color:${D.line}!important}
    .btn{background:${D.btn}!important}
    .btn a{color:${D.btnInk}!important}`;
  const html = `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="x-ua-compatible" content="ie=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>Your Liftoff sign-in code</title>
<style>
  body{margin:0;padding:0;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
  img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}
  a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;font-size:inherit!important;font-family:inherit!important;font-weight:inherit!important;line-height:inherit!important}
  @media (max-width:520px){
    .pad{padding:28px 22px 26px!important}
    .code{font-size:32px!important;letter-spacing:6px!important}
  }
  @media (prefers-color-scheme:dark){${dark}
  }
  [data-ogsc] .ink{color:${D.ink}!important}
  [data-ogsc] .ink2{color:${D.ink2}!important}
  [data-ogsc] .muted{color:${D.muted}!important}
  [data-ogsc] .btn a{color:${D.btnInk}!important}
  [data-ogsb] .bg{background:${D.bg}!important}
  [data-ogsb] .card{background:${D.card}!important}
  [data-ogsb] .well{background:${D.well}!important}
  [data-ogsb] .btn{background:${D.btn}!important}
</style>
<!--[if mso]><style>body,table,td,a,p,span{font-family:Segoe UI,Arial,sans-serif!important}</style><![endif]-->
</head>
<body class="bg" style="margin:0;padding:0;background:${L.bg}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${L.bg};opacity:0">${esc(preheader)}${'&#8199;&#847;'.repeat(40)}</div>
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${L.bg}">
<tr><td align="center" style="padding:40px 12px">
<!--[if mso]><table role="presentation" width="480" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;border-collapse:separate">
<tr><td class="card pad" style="background:${L.card};border:1px solid ${L.line};border-radius:16px;padding:36px 36px 32px">

  <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="padding:0 10px 0 0;vertical-align:middle"><img src="${esc(site)}/email/logo.png" width="36" height="36" alt="" style="display:block;width:36px;height:36px;border-radius:9px"></td>
    <td class="ink" style="vertical-align:middle;${f(15, 20, 600)};color:${L.ink}">Liftoff Cloud</td>
  </tr></table>

  <h1 class="ink" style="margin:28px 0 8px;${f(22, 28, 700)};letter-spacing:-0.3px;color:${L.ink}">Your sign-in code</h1>
  <p class="ink2" style="margin:0 0 20px;${f(15, 22, 400)};color:${L.ink2}">Enter it on the sign-in page.</p>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tr>
    <td class="well" align="center" style="background:${L.well};border:1px solid ${L.line};border-radius:12px;padding:20px 12px 20px 20px">
      <span class="code ink" style="${f(36, 40, 700)};letter-spacing:8px;color:${L.ink};font-variant-numeric:tabular-nums;white-space:nowrap">${spaced}</span>
    </td>
  </tr></table>
  <p class="muted" style="margin:12px 0 0;${f(13, 18, 400)};color:${L.muted}">It works once, for the next ${minutes} minutes.</p>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td style="padding:24px 0 0;font-size:0;line-height:0">&nbsp;</td></tr>
    <tr><td class="rule" style="border-top:1px solid ${L.line};font-size:0;line-height:0;height:1px">&nbsp;</td></tr>
  </table>
  <p class="ink2" style="margin:24px 0 12px;${f(15, 22, 400)};color:${L.ink2}">Or skip the typing:</p>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
    <td class="btn" bgcolor="${L.btn}" style="background:${L.btn};border-radius:10px">
      <a href="${esc(link)}" target="_blank" style="display:inline-block;padding:12px 22px;${f(15, 20, 600)};color:${L.btnInk};text-decoration:none;border-radius:10px">Sign in to Liftoff</a>
    </td>
  </tr></table>

</td></tr>
<tr><td style="padding:22px 24px 0" align="center">
  <p class="muted" style="margin:0 0 6px;${f(12, 18, 400)};color:${L.muted}">Didn’t ask for this? Ignore this email. Nobody can sign in without the code.</p>
  <p class="muted" style="margin:0;${f(12, 18, 400)};color:${L.muted}">Liftoff Cloud · <a class="muted" href="${esc(site)}" target="_blank" style="color:${L.muted};text-decoration:underline">${esc(host)}</a></p>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
  return { subject, text, html };
}
