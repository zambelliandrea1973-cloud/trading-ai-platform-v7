import { AlertCircle } from 'lucide-react';
import { useI18n } from '@/lib/i18n';

export default function NotFound() {
  const { t } = useI18n();
  return <div className="flex min-h-[100dvh] items-center justify-center bg-background px-5">
    <div className="panel w-full max-w-md p-7 text-center">
      <div className="mb-4 flex justify-center text-primary"><AlertCircle size={28} /></div>
      <h1 className="display text-2xl font-bold text-foreground">{t('notfound.title')}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t('notfound.desc')}</p>
    </div>
  </div>;
}
