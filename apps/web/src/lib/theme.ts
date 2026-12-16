export type ThemeMode = 'system' | 'light' | 'dark'

export const THEME_COOKIE_NAME = 'blastmesh_theme'

export function readThemeCookie(): ThemeMode {
  if (typeof document === 'undefined') return 'system'
  const match = document.cookie
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${THEME_COOKIE_NAME}=`))
  const value = match?.split('=')[1]
  if (value === 'light' || value === 'dark' || value === 'system') {
    return value
  }
  return 'system'
}

export function applyTheme(mode: ThemeMode): void {
  if (typeof document === 'undefined') return
  document.cookie = `${THEME_COOKIE_NAME}=${mode}; Path=/; SameSite=Lax; Max-Age=31536000`
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  const isDark = mode === 'dark' || (mode === 'system' && prefersDark)
  document.documentElement.classList.toggle('dark', isDark)
}

export const THEME_INIT_SCRIPT = `(function(){try{var m=document.cookie.match(/(?:^|; )${THEME_COOKIE_NAME}=(light|dark|system)/);var v=m?m[1]:'system';var d=v==='dark'||(v==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d){document.documentElement.classList.add('dark');}else{document.documentElement.classList.remove('dark');}}catch(e){}})();`
