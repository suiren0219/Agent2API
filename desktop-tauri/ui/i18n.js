/* Agent2API · 简体中文轻量文案运行时（零翻译词典、零额外网络请求） */
(() => {
  const LOCALES = [{ code: 'zh-Hans', label: '简体中文', nameKey: '简体中文' }]
  const ATTR_TARGETS = {
    'data-i18n-title': 'title',
    'data-i18n-placeholder': 'placeholder',
    'data-i18n-tip': 'data-tip',
    'data-i18n-aria-label': 'aria-label',
  }

  function t(key, params) {
    let text = typeof key === 'string' ? key : String(key ?? '')
    if (params) {
      text = text.replace(/\{(\w+)\}/g, (_match, name) => (
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : ''
      ))
    }
    return text
  }

  function locale() {
    return 'zh-Hans'
  }

  function rawLocale() {
    return 'zh-Hans'
  }

  function setLocale() {
    // 仅保留简体中文，不触发外语切换或整页刷新
  }

  function sweep(root) {
    const scope = root || document
    for (const el of scope.querySelectorAll('[data-i18n]')) {
      const key = el.dataset.i18n || (el.textContent || '').trim()
      if (key) el.textContent = t(key)
    }
    for (const [attr, target] of Object.entries(ATTR_TARGETS)) {
      for (const el of scope.querySelectorAll('[' + attr + ']')) {
        const key = el.getAttribute(attr)
        if (key) el.setAttribute(target, t(key))
      }
    }
  }

  document.documentElement.lang = 'zh-Hans'
  window.__WB_I18N_INJECTED = true
  window.wbI18n = { t, locale, rawLocale, setLocale, sweep, LOCALES }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => sweep(), { once: true })
  } else {
    sweep()
  }
})()
