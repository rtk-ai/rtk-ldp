(() => {
  'use strict';

  (() => {
    try {
      const HANDOFF = ['ph_distinct_id', 'ph_session_id'];
      const q = location.href.indexOf('?');
      if (q < 0) return;
      const url = new URL(location.href);
      if (!HANDOFF.some((name) => url.searchParams.has(name))) return;
      window.rtkHandoff = {
        distinctId: url.searchParams.get(HANDOFF[0]) || '',
        sessionId: url.searchParams.get(HANDOFF[1]) || '',
      };
      const hash = location.href.indexOf('#', q);
      const end = hash < 0 ? location.href.length : hash;
      const query = location.href.slice(q + 1, end).split('&');
      const kept = query.filter((part) => part && !HANDOFF.includes(part.split('=')[0]));
      const clean = location.href.slice(0, q) + (kept.length ? `?${kept.join('&')}` : '') + location.href.slice(end);
      history.replaceState(history.state, '', clean);
    } catch {}
  })();

  const CONFIG = window.rtkTagConfig || {};
  const IS_PRO = CONFIG.site === 'pro';
  const SITE = IS_PRO ? 'pro' : 'www';
  const IS_PRODUCTION_HOST = location.hostname.endsWith('.rtk-ai.app') && !location.hostname.endsWith('.preprod.rtk-ai.app');
  const productionId = (value) => (IS_PRODUCTION_HOST && value) || '';
  const GA_SITE = productionId(CONFIG.gaSite);
  const GA_SHARED = productionId(CONFIG.gaShared);
  const GOOGLE_ADS = productionId(CONFIG.googleAds);
  const GOOGLE_ADS_SIGNUP_LABEL = productionId(CONFIG.googleAdsSignupLabel);
  const LINKEDIN_PARTNER_ID = productionId(CONFIG.linkedinPartnerId);
  const REDDIT_PIXEL_ID = productionId(CONFIG.redditPixelId);
  const X_PIXEL_ID = productionId(CONFIG.xPixelId);
  const API = (CONFIG.api || '').replace(/\/+$/, '');
  const PRIVACY_URL = CONFIG.privacyUrl || '/privacy';
  const LINKEDIN_CONVERSIONS = CONFIG.linkedinConversions || {};
  const X_EVENTS = CONFIG.xEvents || {};

  const NO_BANNER_COUNTRIES = new Set(['US', 'AU', 'NZ']);

  const AD_EVENTS = {
    install_copy: { linkedin: LINKEDIN_CONVERSIONS.install_copy, reddit: 'InstallCopy', x: X_EVENTS.install_copy },
    generate_lead: { linkedin: LINKEDIN_CONVERSIONS.generate_lead, reddit: 'Lead', x: X_EVENTS.generate_lead },
    begin_checkout: { linkedin: LINKEDIN_CONVERSIONS.begin_checkout, reddit: 'AddToCart', x: X_EVENTS.begin_checkout },
    sign_up: { linkedin: LINKEDIN_CONVERSIONS.sign_up, reddit: 'SignUp', x: X_EVENTS.sign_up },
    view_offer: { reddit: 'ViewContent', x: X_EVENTS.view_offer },
    view_signed_in: { reddit: 'SignedInView', x: X_EVENTS.view_signed_in },
  };
  const REDDIT_STANDARD_EVENTS = new Set(['ViewContent', 'Lead', 'AddToCart', 'SignUp']);

  const BANNER_TEXT = {
    fr: {
      label: 'Choix des cookies',
      text: 'Nous utilisons des cookies pour mesurer notre audience et vous montrer nos annonces sur d’autres sites. Si vous créez un compte, nous partageons aussi une empreinte de votre email avec Google, LinkedIn, Reddit et X, pour mesurer nos annonces et ne pas les montrer à nos clients.',
      privacy: 'Politique de confidentialité',
      analytics: 'Mesure d’audience',
      ads: 'Publicité',
      customize: 'Personnaliser',
      reject: 'Refuser',
      accept: 'Accepter',
      save: 'Enregistrer',
    },
    en: {
      label: 'Cookie choices',
      text: 'We use cookies to measure our audience and to show you our ads on other sites. If you create an account, we also share a hashed version of your email with Google, LinkedIn, Reddit and X, to measure our ads and to avoid showing them to our customers.',
      privacy: 'Privacy Policy',
      analytics: 'Analytics',
      ads: 'Advertising',
      customize: 'Customize',
      reject: 'Decline',
      accept: 'Accept',
      save: 'Save',
    },
  };

  const DAY = 86400;
  const CONSENT_COOKIE = 'rtk_consent';
  const ATTRIBUTION_COOKIE = 'rtk_attribution';
  const CONSENT_DAYS = { user: 180, default: 30 };
  const CAMPAIGN_DAYS = 395;
  const CLICK_ID_DAYS = 90;
  const COUNTRY_TIMEOUT = 2000;
  const DOMAIN = (() => {
    const configured = String(CONFIG.cookieDomain || '').replace(/^\.+/, '');
    if (configured) return `.${configured}`;
    if (location.hostname.endsWith('.preprod.rtk-ai.app')) return '.preprod.rtk-ai.app';
    if (location.hostname.endsWith('.rtk-ai.app')) return '.rtk-ai.app';
    return '';
  })();
  const HAS_DOMAIN = DOMAIN !== '' && location.hostname.endsWith(DOMAIN);
  const COOKIE_DOMAIN = HAS_DOMAIN ? `; Domain=${DOMAIN}` : '';

  const now = () => Math.floor(Date.now() / 1000);

  function readCookie(name) {
    const pair = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
    if (!pair) return null;
    try {
      const value = JSON.parse(decodeURIComponent(pair.slice(name.length + 1)));
      return typeof value === 'object' ? value : null;
    } catch {
      return null;
    }
  }

  function writeCookie(name, value, maxAge) {
    const encoded = encodeURIComponent(JSON.stringify(value));
    document.cookie = `${name}=${encoded}; Path=/; Max-Age=${maxAge}; SameSite=Lax; Secure${COOKIE_DOMAIN}`;
  }

  function readConsent() {
    const c = readCookie(CONSENT_COOKIE);
    const isValid = typeof c?.analytics === 'boolean' && typeof c.ads === 'boolean' && c.at > 0;
    return isValid ? c : null;
  }

  let consent = readConsent();

  const gpc = navigator.globalPrivacyControl === true;
  const isOverriddenByGpc = gpc && consent?.by === 'default' && consent.ads;
  if (isOverriddenByGpc) consent = { ...consent, ads: false };

  const googleTargets = new Set();
  const landedOnAuthPage = isAuthPage();

  function gtag() {
    window.dataLayer.push(arguments);
  }

  function configureGoogle(id, options) {
    if (googleTargets.has(id)) return;
    googleTargets.add(id);
    gtag('config', id, HAS_DOMAIN ? { ...options, cookie_domain: DOMAIN.slice(1) } : options);
  }

  function loadGoogle() {
    const { analytics, ads } = consent;
    if (!analytics && !ads) return;

    const targets = [];
    if (analytics && GA_SITE) targets.push([GA_SITE, siteCampaign()]);
    if (analytics && GA_SHARED) targets.push([GA_SHARED, landedOnAuthPage ? { ignore_referrer: 'true' } : {}]);
    if (ads && GOOGLE_ADS) targets.push([GOOGLE_ADS, isAuthPage() ? { page_location: location.origin + location.pathname } : {}]);
    if (googleTargets.size === 0 && targets.length === 0) return;

    const isFirstLoad = googleTargets.size === 0;
    if (isFirstLoad) {
      window.dataLayer = window.dataLayer || [];
      window.gtag = gtag;
    }
    gtag('consent', isFirstLoad ? 'default' : 'update', {
      analytics_storage: analytics ? 'granted' : 'denied',
      ad_storage: ads ? 'granted' : 'denied',
      ad_user_data: ads ? 'granted' : 'denied',
      ad_personalization: ads ? 'granted' : 'denied',
    });
    if (isFirstLoad) gtag('js', new Date());

    for (const [id, options] of targets) configureGoogle(id, options);
    if (isFirstLoad) loadScript(`https://www.googletagmanager.com/gtag/js?id=${[...googleTargets][0]}`);
  }

  function isAuthPage() {
    return location.pathname.startsWith('/auth/');
  }

  function siteCampaign() {
    if (!IS_PRO || !document.referrer || new URLSearchParams(location.search).has('utm_source')) return {};
    const from = new URL(document.referrer).hostname.replace(/^www\./, '');
    const isSibling = from !== location.hostname && /(^|\.)rtk-ai\.app$/.test(from);
    return isSibling ? { campaign_source: from, campaign_medium: 'referral' } : {};
  }

  function loadScript(src) {
    const script = document.createElement('script');
    script.async = true;
    script.src = src;
    document.head.append(script);
  }

  let adTagsLoaded = false;
  let markAdTagsReady;
  const adTagsReady = new Promise((resolve) => { markAdTagsReady = resolve; });

  function loadAdTags() {
    if (adTagsLoaded || isAuthPage()) return;
    adTagsLoaded = true;

    if (LINKEDIN_PARTNER_ID) {
      window._linkedin_data_partner_ids = [LINKEDIN_PARTNER_ID];
      window.lintrk = (...args) => window.lintrk.q.push(args);
      window.lintrk.q = [];
      loadScript('https://snap.licdn.com/li.lms-analytics/insight.min.js');
    }

    if (REDDIT_PIXEL_ID) {
      const rdt = (...args) => (rdt.sendEvent ? rdt.sendEvent(...args) : rdt.callQueue.push(args));
      rdt.callQueue = [];
      window.rdt = rdt;
      loadScript(`https://www.redditstatic.com/ads/pixel.js?pixel_id=${REDDIT_PIXEL_ID}`);
      rdt('init', REDDIT_PIXEL_ID);
      rdt('track', 'PageVisit');
    }

    if (X_PIXEL_ID) {
      const twq = function () {
        twq.exe ? twq.exe.apply(twq, arguments) : twq.queue.push(arguments);
      };
      twq.version = '1.1';
      twq.queue = [];
      window.twq = twq;
      loadScript('https://static.ads-twitter.com/uwt.js');
      twq('set', 'autoAdvancedMatching', 'false', X_PIXEL_ID);
      twq('set', 'dataLayerTracking', 'false', X_PIXEL_ID);
      twq('set', 'autoConfig', 'false', X_PIXEL_ID);
      twq('set', 'autoDwellTracking', 'false', X_PIXEL_ID);
      twq('config', X_PIXEL_ID);
    }
    markAdTagsReady();
  }

  const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
  const CLICK_ID_SOURCES = { gclid: 'google', gbraid: 'google', wbraid: 'google', li_fat_id: 'linkedin', rdt_cid: 'reddit', twclid: 'x' };
  const CLICK_ID_KEYS = Object.keys(CLICK_ID_SOURCES);
  const FIRST_KEYS = ['first_at', 'first_source', 'first_medium', 'first_campaign', 'first_content', 'first_referrer', 'first_landing'];
  const RTK_KEYS = ['rtk_from', ...FIRST_KEYS];
  const SIGN_IN_HOSTS = ['accounts.google.com', 'login.microsoftonline.com', 'polar.sh', 'stripe.com'];
  const landing = new URLSearchParams(location.search);
  const landingPath = location.pathname;
  const landingReferrer = externalReferrer();
  const landedAt = now();

  function externalReferrer() {
    if (landedOnAuthPage || !document.referrer) return '';
    let url;
    try {
      url = new URL(document.referrer);
    } catch {
      return '';
    }
    const host = url.hostname.toLowerCase();
    if (!host || host === location.hostname || /(^|\.)rtk-ai\.app$/.test(host)) return '';
    if (SIGN_IN_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return '';
    if (host === 'github.com' && url.pathname.startsWith('/login')) return '';
    return host;
  }

  function firstTouch(clickId) {
    const touch = {
      first_at: landedAt,
      first_source: landing.get('utm_source') || CLICK_ID_SOURCES[clickId] || landingReferrer || 'direct',
      first_medium: landing.get('utm_medium') || (clickId ? 'paid' : landingReferrer ? 'referral' : 'none'),
    };
    if (landing.get('utm_campaign')) touch.first_campaign = landing.get('utm_campaign');
    if (landing.get('utm_content')) touch.first_content = landing.get('utm_content');
    if (landingReferrer) touch.first_referrer = landingReferrer;
    touch.first_landing = `${SITE}:${landingPath}`;
    for (const key of Object.keys(touch)) {
      if (typeof touch[key] === 'string') touch[key] = touch[key].slice(0, 500);
    }
    return touch;
  }

  function saveAttribution() {
    const saved = readCookie(ATTRIBUTION_COOKIE) ?? {};
    let data = { ...saved };
    const clickId = CLICK_ID_KEYS.find((key) => landing.has(key));
    const isPaid = clickId !== undefined || landing.get('utm_medium') === 'paid';
    const wasPaid = ['first_paid', ...CLICK_ID_KEYS].some((key) => key in data);

    if (isPaid || (landing.has('utm_source') && !wasPaid)) {
      const source = landing.get('utm_source') || CLICK_ID_SOURCES[clickId] || 'unknown';
      const firstPaid = data.first_paid ?? [source, landing.get('utm_campaign')].filter(Boolean).join('/').slice(0, 500);
      const kept = {};
      for (const key of RTK_KEYS) if (key in data) kept[key] = data[key];
      data = { at: landedAt, ...kept };
      if (isPaid) data.first_paid = firstPaid;
      for (const key of [...UTM_KEYS, ...CLICK_ID_KEYS]) {
        if (landing.has(key)) data[key] = landing.get(key).slice(0, 500);
      }
    }

    if (data.first_at > 0 && now() - data.first_at >= CAMPAIGN_DAYS * DAY) for (const key of RTK_KEYS) delete data[key];

    if (consent.analytics) {
      if (landing.has('rtk_from')) data.rtk_from = landing.get('rtk_from').slice(0, 500);
      if (!(data.first_at > 0)) Object.assign(data, firstTouch(clickId));
    }

    if (!consent.analytics) for (const key of ['first_paid', ...UTM_KEYS, ...RTK_KEYS]) delete data[key];
    const areClicksTooOld = now() - data.at > CLICK_ID_DAYS * DAY;
    if (!consent.ads || areClicksTooOld) for (const key of CLICK_ID_KEYS) delete data[key];

    if (JSON.stringify(data) === JSON.stringify(saved)) return;

    const hasAny = (keys) => keys.some((key) => key in data);
    const deadlines = [];
    if (data.at > 0) {
      if (hasAny(['first_paid', ...UTM_KEYS])) deadlines.push(data.at + CAMPAIGN_DAYS * DAY);
      else if (hasAny(CLICK_ID_KEYS)) deadlines.push(data.at + CLICK_ID_DAYS * DAY);
    }
    if (data.first_at > 0 && hasAny(RTK_KEYS)) deadlines.push(data.first_at + CAMPAIGN_DAYS * DAY);
    const maxAge = deadlines.length ? Math.max(...deadlines) - now() : 0;
    writeCookie(ATTRIBUTION_COOKIE, data, Math.max(maxAge, 0));
  }

  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });

  function applyConsent() {
    saveAttribution();
    if (!consent.analytics || !consent.ads) clearTagCookies();
    if (IS_PRO) renewCookies();
    loadGoogle();
    if (consent.ads) loadAdTags();
    markReady();
  }

  function setConsent(analytics, ads, by) {
    const choice = { analytics, ads, by, at: now() };
    writeCookie(CONSENT_COOKIE, choice, CONSENT_DAYS[by] * DAY);
    adoptConsent(choice);
  }

  let isReloading = false;

  function adoptConsent(choice) {
    const isWithdrawal = (consent?.analytics && !choice.analytics) || (consent?.ads && !choice.ads);
    pendingRenewal?.abort();
    consent = choice;
    closeBanner();
    if (isWithdrawal) stopTags();
    else applyConsent();
    document.dispatchEvent(new Event('rtk:consent'));
    if (isWithdrawal) {
      isReloading = true;
      location.reload();
    }
  }

  function stopTags() {
    for (const id of [GA_SITE, GA_SHARED]) if (id) window[`ga-disable-${id}`] = true;
    saveAttribution();
    clearTagCookies();
  }

  function clearTagCookies() {
    const withdrawn = [];
    const withdrawnKeys = [];
    if (!consent.analytics) {
      withdrawn.push('_ga', 'ph_');
      withdrawnKeys.push('ph_', '__ph_opt_in_out_');
    }
    if (!consent.ads) {
      withdrawn.push('_gcl_', '_rdt_', 'li_', '_tw');
      withdrawnKeys.push('_gcl_', 'li_hem');
    }
    for (const storage of ['localStorage', 'sessionStorage']) {
      try {
        const keys = Object.keys(window[storage]);
        for (const key of keys) {
          if (withdrawnKeys.some((prefix) => key.startsWith(prefix))) window[storage].removeItem(key);
        }
      } catch {}
    }
    for (const pair of document.cookie.split('; ')) {
      const name = pair.split('=')[0];
      if (withdrawn.some((prefix) => name.startsWith(prefix))) {
        document.cookie = `${name}=; Path=/; Max-Age=0${COOKIE_DOMAIN}`;
        document.cookie = `${name}=; Path=/; Max-Age=0`;
      }
    }
  }

  function refreshConsent() {
    const saved = readConsent();
    if (!saved) return;
    if (saved.analytics !== consent?.analytics || saved.ads !== consent?.ads) adoptConsent(saved);
  }

  async function decide() {
    if (consent) {
      if (isOverriddenByGpc) {
        setConsent(consent.analytics, false, 'default');
        clearTagCookies();
      } else {
        applyConsent();
      }
      return;
    }

    const country = await fetchCountry();
    if (consent) return;
    if (NO_BANNER_COUNTRIES.has(country)) setConsent(true, !gpc, 'default');
    else whenBodyReady(openBanner);
  }

  async function fetchCountry() {
    if (!API) return null;
    try {
      const response = await fetch(`${API}/api/geo`, { signal: AbortSignal.timeout(COUNTRY_TIMEOUT) });
      return response.ok ? (await response.json()).country : null;
    } catch {
      return null;
    }
  }

  let pendingRenewal;

  function renewCookies() {
    if (!API) return;
    pendingRenewal = new AbortController();
    const { signal } = pendingRenewal;
    fetch(`${API}/api/cookies/renew`, { method: 'POST', credentials: 'include', signal }).catch(() => {});
  }

  function countBanner(result) {
    if (!API) return;
    fetch(`${API}/api/banner-count`, { method: 'POST', body: result, credentials: 'omit', keepalive: true }).catch(() => {});
  }

  function whenBodyReady(callback) {
    if (document.body) callback();
    else document.addEventListener('DOMContentLoaded', callback, { once: true });
  }

  function openBanner() {
    if (document.getElementById('consent-banner')) return;
    const isFrench = /^\/fr(\/|$)/.test(location.pathname) || navigator.language.toLowerCase().startsWith('fr');
    const t = BANNER_TEXT[isFrench ? 'fr' : 'en'];

    const banner = document.createElement('div');
    banner.id = 'consent-banner';
    banner.className = 'consent-banner';
    banner.lang = isFrench ? 'fr' : 'en';
    banner.tabIndex = -1;
    banner.setAttribute('role', 'dialog');
    banner.setAttribute('aria-label', t.label);
    banner.innerHTML = `
      <p>${t.text} <a href="${PRIVACY_URL}">${t.privacy}</a></p>
      <div class="consent-actions">
        <button type="button" class="consent-accept" data-action="reject">${t.reject}</button>
        <button type="button" class="consent-accept" data-action="accept">${t.accept}</button>
        <button type="button" class="consent-decline" data-action="customize">${t.customize}</button>
      </div>
      <div class="consent-options" hidden>
        <label><input type="checkbox" name="analytics"> ${t.analytics}</label>
        <label><input type="checkbox" name="ads"> ${t.ads}</label>
        <button type="button" class="consent-accept" data-action="save">${t.save}</button>
      </div>`;

    const analyticsBox = banner.querySelector('[name="analytics"]');
    const adsBox = banner.querySelector('[name="ads"]');
    analyticsBox.checked = consent?.analytics ?? false;
    adsBox.checked = consent?.ads ?? false;

    const answer = (analytics, ads) => {
      countBanner(`analytics=${Number(analytics)}&ads=${Number(ads)}`);
      setConsent(analytics, ads, 'user');
    };
    const actions = {
      accept: () => answer(true, true),
      reject: () => answer(false, false),
      save: () => answer(analyticsBox.checked, adsBox.checked),
      customize: () => {
        banner.querySelector('.consent-actions').hidden = true;
        banner.querySelector('.consent-options').hidden = false;
        analyticsBox.focus();
      },
    };
    banner.addEventListener('click', (event) => {
      actions[event.target.closest('button')?.dataset.action]?.();
    });

    document.body.prepend(banner);
    countBanner('shown');
  }

  let focusBeforeBanner = null;

  function reopenBanner() {
    focusBeforeBanner = document.activeElement;
    openBanner();
    document.getElementById('consent-banner').focus();
  }

  function closeBanner() {
    document.getElementById('consent-banner')?.remove();
    focusBeforeBanner?.focus();
    focusBeforeBanner = null;
  }

  async function track(name, params = {}, signup) {
    await ready;
    refreshConsent();
    if (isReloading) await new Promise(() => {});
    if ((consent.analytics || consent.ads) && googleTargets.size > 0) gtag('event', name, params);
    if (consent.ads && AD_EVENTS[name]) trackAds(AD_EVENTS[name], signup);
  }

  async function trackAds({ linkedin, reddit, x }, signup) {
    await adTagsReady;
    if (signup) {
      if (LINKEDIN_PARTNER_ID) window.lintrk('setUserData', { email: signup.email });
      if (REDDIT_PIXEL_ID) window.rdt('init', REDDIT_PIXEL_ID, { email: signup.email });
    }
    if (linkedin && LINKEDIN_PARTNER_ID) window.lintrk('track', { conversion_id: linkedin, ...(signup && { event_id: signup.id }) });
    const options = signup ? { conversionId: signup.id } : {};
    if (REDDIT_PIXEL_ID) {
      if (REDDIT_STANDARD_EVENTS.has(reddit)) window.rdt('track', reddit, options);
      else window.rdt('track', 'Custom', { ...options, customEventName: reddit });
    }
    if (x && X_PIXEL_ID) window.twq('event', x, signup ? { conversion_id: signup.id, email_address: signup.email } : {});
  }

  async function trackSignup({ id, email, method }) {
    await ready;
    if (consent.ads) await adTagsReady;
    await track('sign_up', { method }, { id, email });
    if (!consent.ads || !GOOGLE_ADS || !GOOGLE_ADS_SIGNUP_LABEL || !googleTargets.has(GOOGLE_ADS)) return;
    gtag('set', 'user_data', { email });
    gtag('event', 'conversion', {
      send_to: `${GOOGLE_ADS}/${GOOGLE_ADS_SIGNUP_LABEL}`,
      transaction_id: id,
    });
  }

  function trackPageChange() {
    const wereLoaded = adTagsLoaded;
    refreshConsent();
    if (isReloading) return;
    if (!wereLoaded) {
      if (consent?.ads) loadAdTags();
      return;
    }
    if (LINKEDIN_PARTNER_ID) window.lintrk('track');
    if (REDDIT_PIXEL_ID) window.rdt('track', 'PageVisit');
  }

  window.rtkConsentReset = () => whenBodyReady(reopenBanner);
  window.rtkOptOutAds = () => setConsent(consent?.analytics ?? false, false, 'user');
  window.rtkVisitor = () => ({ consent, attribution: readCookie(ATTRIBUTION_COOKIE) });
  window.rtkTrack = track;
  window.rtkTrackSignup = trackSignup;
  window.rtkTrackPageChange = trackPageChange;

  try {
    localStorage.removeItem('rtk-consent');
  } catch {}

  decide();
  for (const type of ['focus', 'pageshow']) window.addEventListener(type, refreshConsent);
  document.addEventListener('visibilitychange', refreshConsent);
})();
