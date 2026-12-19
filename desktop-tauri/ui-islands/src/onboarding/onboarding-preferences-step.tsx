import * as React from 'react'
import {
  Card,
  CardContent,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui'
import { t } from '../i18n'
import {
  THEME_EVENT,
  THEME_MODES,
  ZOOM_EVENT,
  ZOOM_PERCENTS,
  readThemeMode,
  readZoomPercent,
  shared,
  type ThemeMode,
} from '../islands/settings-model'

export function OnboardingPreferencesStep() {
  const [theme, setTheme] = React.useState<ThemeMode>(readThemeMode)
  const [zoom, setZoom] = React.useState<number>(readZoomPercent)
  const isWeb = shared().workbuddyDesktop?.platform === 'web'

  React.useEffect(() => {
    const onTheme = (event: Event) => setTheme(String((event as CustomEvent).detail || 'system') as ThemeMode)
    const onZoom = (event: Event) => setZoom(Number((event as CustomEvent).detail) || 100)
    window.addEventListener(THEME_EVENT, onTheme)
    window.addEventListener(ZOOM_EVENT, onZoom)
    return () => {
      window.removeEventListener(THEME_EVENT, onTheme)
      window.removeEventListener(ZOOM_EVENT, onZoom)
    }
  }, [])

  function handleThemeChange(next: ThemeMode) {
    setTheme(next)
    const apply = shared().wbApp?.applyTheme
    if (apply) {
      apply(next)
      return
    }
    document.documentElement.dataset.theme = next
    try {
      localStorage.setItem('workbuddy-desktop-theme', next)
    } catch {
      /* ignore */
    }
  }

  function handleZoomChange(nextRaw: string | null) {
    if (!nextRaw) return
    const next = Number(nextRaw)
    if (!Number.isFinite(next)) return
    setZoom(next)
    shared().wbApp?.applyZoom?.(next)
  }

  const zoomLabel = zoom === 100 ? t('100%（默认）') : `${zoom}%`

  return (
    <div className='flex flex-col gap-4'>
      <Card>
        <CardContent className='divide-y divide-hairline p-0'>
          <div className='flex flex-wrap items-center justify-between gap-3 px-4 py-3.5'>
            <div className='text-[13px] font-medium text-foreground'>{t('显示模式')}</div>
            <SegmentedControl<ThemeMode>
              aria-label={t('显示模式')}
              options={THEME_MODES}
              value={theme}
              onValueChange={handleThemeChange}
            />
          </div>

          {!isWeb ? (
            <div className='flex flex-wrap items-center justify-between gap-3 px-4 py-3.5'>
              <div>
                <div className='text-[13px] font-medium text-foreground'>{t('界面缩放')}</div>
                <div className='text-[12px] text-muted-foreground'>
                  {t('按比例整体放大或缩小文字与控件')}
                </div>
              </div>
              <Select value={String(zoom)} onValueChange={handleZoomChange}>
                <SelectTrigger className='w-[144px]' aria-label={t('界面缩放比例')}>
                  <SelectValue>{zoomLabel}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {ZOOM_PERCENTS.map(percent => (
                    <SelectItem key={percent} value={String(percent)}>
                      {percent === 100 ? t('100%（默认）') : `${percent}%`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}
