import { BarChart3, FlaskConical, Landmark, Cpu, Bot, History, LayoutDashboard, LineChart, LogOut, Menu, Newspaper, Radar, Settings, ShieldCheck, SlidersHorizontal, ToggleLeft, WalletCards, X } from 'lucide-react';
import { useClerk, useUser } from '@clerk/react';
import { Link, useLocation } from 'wouter';
import { useEffect, useState, type ReactNode } from 'react';
import { useI18n, type Locale } from '@/lib/i18n';
import { InfoButton } from '@/components/info-button';
import { AppLogo } from '@/components/app-logo';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';

const navGroups = [
  { key: 'observe', items: [
    { href: '/', key: 'overview', icon: LayoutDashboard },
    { href: '/markets', key: 'markets', icon: LineChart },
    { href: '/opportunities', key: 'opportunities', icon: Radar },
    { href: '/news', key: 'news', icon: Newspaper },
  ]},
  { key: 'decide', items: [
    { href: '/portfolio', key: 'portfolio', icon: WalletCards },
    { href: '/history', key: 'history', icon: History },
    { href: '/reports', key: 'reports', icon: BarChart3 },
  ]},
  { key: 'execution', items: [
    { href: '/axi-demo', key: 'axiDemo', icon: Landmark },
    { href: '/andrea10', key: 'andrea10', icon: Bot },
  ]},
  { key: 'laboratory', items: [
    { href: '/laboratory', key: 'laboratory', icon: FlaskConical },
    { href: '/simulator', key: 'simulator', icon: SlidersHorizontal },
    { href: '/backtest', key: 'backtest', icon: BarChart3 },
  ]},
  { key: 'control', items: [
    { href: '/risk', key: 'risk', icon: ShieldCheck },
    { href: '/strategy-control', key: 'strategyControl', label: 'Modalità operative', icon: ToggleLeft },
    { href: '/system', key: 'system', icon: Cpu },
    { href: '/settings', key: 'settings', icon: Settings },
  ]},
];

type Section = 'axi' | 'lab' | 'neutral';
function sectionOf(location: string): Section {
  if (location.startsWith('/axi-demo')) return 'axi';
  if (['/laboratory', '/simulator', '/backtest', '/strategy-control'].some((p) => location.startsWith(p))) return 'lab';
  return 'neutral';
}

function Logo() {
  const { t } = useI18n();
  return <Link href="/" className="flex items-center gap-3 no-underline" data-testid="link-brand">
    <AppLogo className="h-10 w-10 rounded-lg shadow-sm" />
    <span className="leading-tight"><span className="block display text-[15px] font-bold tracking-tight text-foreground">VECTOR / AI</span><span className="mono text-[9px] uppercase tracking-[.2em] text-muted-foreground">{t('shell.tagline')}</span></span>
  </Link>;
}

export function Shell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  useEffect(() => { setMobileMenuOpen(false); }, [location]);
  const { locale, setLocale, t } = useI18n();
  const section = sectionOf(location);
  const { user } = useUser();
  const { signOut } = useClerk();
  const displayName = user?.firstName || user?.username || user?.primaryEmailAddress?.emailAddress?.split('@')[0] || t('shell.analyst');
  const initials = displayName.slice(0, 2).toUpperCase();
  const navLabel = (item: { key: string; label?: string }) => item.label ?? t(`nav.${item.key}` as Parameters<typeof t>[0]);
  return <div className="app-shell">
    <aside className="app-sidebar">
      <div className="mb-9 flex items-center justify-between"><Logo /><span className="hidden rounded border border-primary/30 px-1.5 py-1 mono text-[9px] text-primary md:block">V7</span></div>
      <nav className="sidebar-nav space-y-7" aria-label="Primary navigation">
        {navGroups.map((group) => <div key={group.key}>
          <p className="eyebrow mb-2 px-3">{t(`nav.${group.key}` as Parameters<typeof t>[0])}</p>
          <div className="space-y-1">{group.items.map((item) => {
            const Icon = item.icon;
            const active = item.href === '/' ? location === '/' : location.startsWith(item.href);
            const label = navLabel(item);
            return <Link key={item.href} href={item.href} className={`group flex items-center gap-3 rounded-md px-3 py-2.5 text-[13px] font-semibold no-underline transition ${active ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'}`} data-testid={`link-nav-${item.key}`}>
              <Icon size={16} strokeWidth={active ? 2.5 : 1.8} /><span>{label}</span>{item.key === 'opportunities' && <span className={`ml-auto rounded-full px-1.5 py-0.5 mono text-[9px] ${active ? 'bg-background/20' : 'bg-accent/15 text-accent'}`}>04</span>}
            </Link>;
          })}</div>
        </div>)}
      </nav>
      <div className="mt-auto hidden border-t border-sidebar-border pt-5 md:block"><div className="flex items-center gap-2.5"><div className="flex h-8 w-8 items-center justify-center rounded-full bg-secondary mono text-xs text-primary">{initials}</div><div className="min-w-0"><p className="truncate text-xs font-semibold text-foreground">{displayName}</p><p className="mono text-[10px] text-muted-foreground">{t('shell.signedInAs')} · {t('shell.beginner')}</p></div></div><button type="button" onClick={() => signOut({ redirectUrl: import.meta.env.BASE_URL.replace(/\/$/, '') || '/' })} className="mt-4 inline-flex w-full items-center gap-2 rounded-md border border-border px-3 py-2 text-xs font-semibold text-muted-foreground transition hover:border-destructive/40 hover:text-destructive" data-testid="button-sign-out"><LogOut size={14} />{t('shell.signOut')}</button></div>
    </aside>
    <main className="main-canvas">
      <header className="flex h-[68px] items-center justify-between border-b border-border px-5 md:px-9">
        <div className="flex min-w-0 items-center gap-2"><AppLogo className="mr-1 h-9 w-9 rounded-lg md:hidden" />{section !== 'neutral' && <><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /><span className="truncate mono text-[10px] uppercase tracking-[.12em] text-foreground" data-testid="text-shell-section">{t(section === 'lab' ? 'shell.labBadge' : 'shell.axiBadge')}</span><InfoButton title={t(section === 'lab' ? 'shell.labInfoTitle' : 'shell.axiInfoTitle')} testId="button-info-shell"><p>{t(section === 'lab' ? 'shell.labInfo' : 'shell.axiInfo')}</p></InfoButton></>}</div>
        <div className="flex items-center gap-3"><div className="flex rounded-md border border-border p-0.5" role="group" aria-label={t('language.label')}><button onClick={() => setLocale('it')} className={`px-2 py-1 mono text-[10px] ${locale === 'it' ? 'rounded bg-primary text-primary-foreground' : 'text-muted-foreground'}`} aria-pressed={locale === 'it'}>IT</button><button onClick={() => setLocale('en')} className={`px-2 py-1 mono text-[10px] ${locale === 'en' ? 'rounded bg-primary text-primary-foreground' : 'text-muted-foreground'}`} aria-pressed={locale === 'en'}>EN</button></div><button className="rounded-md p-2 text-muted-foreground hover:bg-secondary hover:text-foreground" data-testid="button-dismiss-alert" onClick={() => undefined} aria-label={t('shell.dismiss')}><X size={16} /></button></div>
      </header>
      {children}
    </main>
    <nav className="mobile-nav fixed bottom-0 left-0 right-0 z-10 hidden items-center justify-around border-t border-border bg-sidebar/95 p-2 backdrop-blur" aria-label="Mobile navigation">
      {[navGroups[0].items[0], navGroups[2].items[0], navGroups[3].items[0], navGroups[4].items[0]].map((item) => { const Icon = item.icon; const label = navLabel(item); return <Link key={item.href} href={item.href} className={`flex min-h-11 min-w-11 flex-col items-center gap-1 px-2 py-1.5 text-[9px] no-underline ${location === item.href ? 'text-primary' : 'text-muted-foreground'}`} data-testid={`link-mobile-${item.key}`}><Icon size={17} /><span>{label}</span></Link>; })}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetTrigger asChild>
          <button type="button" className="flex min-h-11 min-w-11 flex-col items-center gap-1 px-2 py-1.5 text-[9px] text-muted-foreground" data-testid="button-mobile-menu" aria-label={t('shell.allPages')}>
            <Menu size={17} /><span>{t('shell.menu')}</span>
          </button>
        </SheetTrigger>
        <SheetContent side="left" className="flex h-[100dvh] flex-col gap-0 overflow-y-auto bg-sidebar pb-[max(1.5rem,env(safe-area-inset-bottom))] data-[state=open]:animate-none data-[state=closed]:animate-none">
          <SheetTitle className="display mb-1 text-lg">{t('shell.menu')}</SheetTitle>
          <SheetDescription className="mb-5 text-xs">{t('shell.allPages')}</SheetDescription>
          <nav className="space-y-5" aria-label={t('shell.allPages')}>
            {navGroups.map(group => <div key={group.key}>
              <p className="eyebrow mb-2 px-3">{t(`nav.${group.key}` as Parameters<typeof t>[0])}</p>
              <div className="space-y-1">{group.items.map(item => {
                const Icon = item.icon;
                const active = item.href === '/' ? location === '/' : location.startsWith(item.href);
                return <Link key={item.href} href={item.href} onClick={() => setMobileMenuOpen(false)} aria-current={active ? 'page' : undefined} data-testid={`link-mobile-menu-${item.key}`} className={`flex min-h-11 items-center gap-3 rounded-md px-3 py-2.5 text-sm font-semibold no-underline ${active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-sidebar-accent hover:text-foreground'}`}>
                  <Icon size={18} /><span>{navLabel(item)}</span>
                </Link>;
              })}</div>
            </div>)}
          </nav>
          <button type="button" onClick={() => signOut({ redirectUrl: import.meta.env.BASE_URL.replace(/\/$/, '') || '/' })} className="mt-5 flex min-h-11 items-center gap-3 rounded-md border border-border px-3 text-sm text-muted-foreground" data-testid="button-mobile-sign-out"><LogOut size={18} />{t('shell.signOut')}</button>
        </SheetContent>
      </Sheet>
    </nav>
  </div>;
}