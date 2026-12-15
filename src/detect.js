// Runs inside the page: returns a reason string when the page looks like a CAPTCHA / bot challenge
const DETECT_CHALLENGE = `(() => {
  const t = (document.title || '').toLowerCase();
  const body = ((document.body && document.body.innerText) || '').slice(0, 6000).toLowerCase();
  const frames = [...document.querySelectorAll('iframe')].map((f) => f.src || '');
  if (frames.some((u) => /recaptcha|hcaptcha|challenges\\.cloudflare\\.com|turnstile|arkoselabs|funcaptcha|captcha-delivery|perimeterx|px-captcha/.test(u))) return 'CAPTCHA on page';
  if (document.querySelector('.g-recaptcha,.h-captcha,.cf-turnstile,#challenge-form,#cf-challenge-running,#px-captcha')) return 'CAPTCHA on page';
  if (/just a moment|attention required|are you a robot|verify you are human|security check|access denied|bot detection/.test(t)) return 'challenge page: ' + document.title;
  if (/verify (that )?you('| a)re (a )?human|are you a robot|unusual traffic|press (&|and) hold|complete the security check|i'm not a robot|confirm you are human/.test(body)) return 'human verification requested';
  return null;
})()`;

module.exports = { DETECT_CHALLENGE };
