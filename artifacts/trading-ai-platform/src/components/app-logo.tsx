export const APP_LOGO_SRC = `${import.meta.env.BASE_URL}icons/vector-ai-logo.png`;

export function AppLogo({ className = '' }: { className?: string }) {
  return <img
    src={APP_LOGO_SRC}
    alt="VECTOR / AI"
    width={512}
    height={512}
    className={`shrink-0 object-contain ${className}`}
    decoding="async"
  />;
}