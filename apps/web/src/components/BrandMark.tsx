export function FinobixBrandMark({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
      <circle cx="16" cy="16" r="12.5" stroke="currentColor" strokeWidth="2.2" />
      <path
        d="M12.5 11.5H20.5M12.5 16H18.5M12.5 11.5V21"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="20.5" cy="20" r="2" fill="#42C251" />
    </svg>
  );
}
