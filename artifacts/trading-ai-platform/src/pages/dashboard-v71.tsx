import { useUser } from '@clerk/react';
import { PageHeader, Notice } from '@/components/common';
import { DashboardBertoPerformance } from '@/components/dashboard-berto-performance';
import { FiveBrainsRecord } from '@/pages/recorded-bot-pages';
import { useI18n } from '@/lib/i18n';

export function DashboardV71Page() {
  const { t } = useI18n();
  const { user } = useUser();
  const displayName = user?.firstName || user?.username || user?.primaryEmailAddress?.emailAddress?.split('@')[0] || t('shell.analyst');

  return <div className="content-wrap">
    <PageHeader
      eyebrow="PANORAMICA OPERATIVA / V7.1"
      title={`${t('dashboard.greeting')} ${displayName}.`}
      subtitle={t('dashboard.subtitle')}
    />

    <Notice tone="amber">
      <span>{t('botData.sourcePolicy')}</span>
    </Notice>

    <div className="mt-5">
      <DashboardBertoPerformance />
      <FiveBrainsRecord />
    </div>
  </div>;
}
