import type { CSSProperties } from 'react';

type CurrencySymbol = '$' | '₹' | '£' | '€';

interface FloatingNoteProps {
  symbol: CurrencySymbol;
  className: string;
  rotation: string;
  delay?: string;
  variant?: 'a' | 'b';
  accent: 'green' | 'navy' | 'steel' | 'slate';
}

const ACCENT_MAP: Record<FloatingNoteProps['accent'], string> = {
  green:
    'border-[#42c251]/35 bg-gradient-to-br from-[#ffffff]/90 via-[#42c251]/[0.10] to-[#e6e7ee]/55 text-[#229a34] shadow-[0_8px_22px_rgba(32,41,76,0.07)] dark:border-[#42c251]/28 dark:from-[#141828]/88 dark:via-[#42c251]/[0.12] dark:to-[#1a2035]/70 dark:text-[#55d665]',
  navy:
    'border-[#375390]/30 bg-gradient-to-br from-[#ffffff]/90 via-[#375390]/[0.08] to-[#e6e7ee]/55 text-[#20294c] shadow-[0_8px_22px_rgba(32,41,76,0.07)] dark:border-[#6c8fe0]/28 dark:from-[#141828]/88 dark:via-[#375390]/[0.16] dark:to-[#1a2035]/70 dark:text-[#98a0be]',
  steel:
    'border-[#c7cbdb] bg-gradient-to-br from-[#ffffff]/88 via-[#f7f8fb]/90 to-[#e6e7ee]/65 text-[#375390] shadow-[0_8px_22px_rgba(32,41,76,0.06)] dark:border-[#2f3858] dark:from-[#141828]/88 dark:via-[#1a2035]/90 dark:to-[#222943]/70 dark:text-[#7ea6ff]',
  slate:
    'border-[#c7cbdb] bg-gradient-to-br from-[#ffffff]/88 via-[#e6e7ee]/55 to-[#42c251]/[0.07] text-[#676b89] shadow-[0_8px_22px_rgba(32,41,76,0.06)] dark:border-[#2f3858] dark:from-[#141828]/88 dark:via-[#222943]/70 dark:to-[#42c251]/[0.08] dark:text-[#98a0be]',
};

const FLOATING_NOTES: FloatingNoteProps[] = [
  {
    symbol: '$',
    className: 'absolute top-[19%] left-[5%] hidden opacity-95 md:block lg:left-[14%]',
    rotation: '-13deg',
    variant: 'a',
    accent: 'green',
  },
  {
    symbol: '₹',
    className: 'absolute bottom-[11%] left-[6%] hidden opacity-90 sm:block md:top-[69%] md:bottom-auto md:left-[5%] lg:top-[58%] lg:left-[20%]',
    rotation: '11deg',
    delay: '-3.5s',
    variant: 'b',
    accent: 'navy',
  },
  {
    symbol: '$',
    className: 'absolute top-[22%] right-[5%] hidden opacity-90 md:block lg:right-[15%]',
    rotation: '12deg',
    delay: '-1.8s',
    variant: 'b',
    accent: 'steel',
  },
  {
    symbol: '€',
    className: 'absolute right-[6%] bottom-[11%] hidden opacity-85 sm:block md:bottom-[10%] lg:right-[20%] lg:bottom-[16%]',
    rotation: '-10deg',
    delay: '-5s',
    variant: 'a',
    accent: 'slate',
  },
];

const FLOATING_GLYPHS: Array<{ symbol: CurrencySymbol; className: string; style: CSSProperties }> = [
  {
    symbol: '$',
    className:
      'ai-glyph font-num absolute top-[14%] left-[26%] text-2xl font-light text-[#42c251]/45 select-none sm:left-[30%] dark:text-[#55d665]/35',
    style: { animationDelay: '-0.8s' },
  },
  {
    symbol: '$',
    className:
      'ai-glyph font-num absolute top-[44%] left-[5%] text-4xl font-extralight text-[#375390]/22 select-none sm:left-[27%] dark:text-[#7ea6ff]/22',
    style: { animationDelay: '-3.1s', animationDuration: '9.5s' },
  },
  {
    symbol: '₹',
    className:
      'ai-glyph font-num absolute top-[16%] right-[24%] text-3xl font-extralight text-[#20294c]/20 select-none sm:right-[29%] dark:text-[#98a0be]/22',
    style: { animationDelay: '-2s', animationDuration: '10s' },
  },
  {
    symbol: '$',
    className:
      'ai-glyph font-num absolute right-[6%] bottom-[36%] text-4xl font-extralight text-[#42c251]/30 select-none sm:right-[28%] dark:text-[#42c251]/24',
    style: { animationDelay: '-4.4s', animationDuration: '11s' },
  },
  {
    symbol: '£',
    className:
      'ai-glyph font-num absolute bottom-[11%] left-[12%] text-xl font-light text-[#676b89]/30 select-none sm:left-[47%] dark:text-[#98a0be]/24',
    style: { animationDelay: '-1.2s', animationDuration: '8.5s' },
  },
];

function MinimalCurrencyNote({
  symbol,
  className,
  rotation,
  delay = '0s',
  variant = 'a',
  accent,
}: FloatingNoteProps) {
  return (
    <div
      style={{ '--note-rot': rotation, animationDelay: delay } as CSSProperties}
      className={`${variant === 'a' ? 'ai-note-a' : 'ai-note-b'} ${className}`}
    >
      <div
        className={`relative flex h-24 w-44 items-center justify-center rounded-[16px] border backdrop-blur-sm sm:h-28 sm:w-52 ${ACCENT_MAP[accent]}`}
      >
        <div className="pointer-events-none absolute inset-2 rounded-[10px] border border-current opacity-20" />
        <span className="font-num absolute top-2.5 left-3.5 text-[11px] font-bold tracking-tight opacity-70">
          {symbol}
        </span>
        <span className="font-num absolute right-3.5 bottom-2.5 text-[11px] font-bold tracking-tight opacity-70">
          {symbol}
        </span>
        <div className="flex h-11 w-11 items-center justify-center rounded-full border border-current/35 bg-[var(--color-surface)]/75 shadow-subtle">
          <span className="font-num text-xl font-bold tracking-tight opacity-95">{symbol}</span>
        </div>
      </div>
    </div>
  );
}

export function AuthAmbientWaves() {
  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
      {/* Pointer-following subtle spotlight tuned to the UI palette */}
      <div
        className="absolute inset-0 opacity-85 transition-opacity duration-500 dark:opacity-65"
        style={{
          background:
            'radial-gradient(600px circle at var(--mx) var(--my), rgba(55, 83, 144, 0.08), rgba(66, 194, 81, 0.05) 42%, transparent 72%)',
        }}
      />

      {/* Soft ambient canvas tints (no dark neon blobs) */}
      <div className="absolute -top-36 -left-24 h-[420px] w-[420px] rounded-full bg-[#42c251]/[0.07] blur-[95px] dark:bg-[#42c251]/[0.08]" />
      <div className="absolute top-1/3 -right-28 h-[440px] w-[440px] rounded-full bg-[#375390]/[0.07] blur-[100px] dark:bg-[#6c8fe0]/[0.09]" />

      {/* Minimal silk currency flow ribbons */}
      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="none"
        className="ai-wave-1 absolute inset-0 h-full w-full opacity-70 dark:opacity-55"
      >
        <defs>
          <linearGradient id="finobix-wave-grad-1" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#42c251" stopOpacity="0" />
            <stop offset="25%" stopColor="#42c251" stopOpacity="0.34" />
            <stop offset="55%" stopColor="#375390" stopOpacity="0.32" />
            <stop offset="80%" stopColor="#20294c" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#42c251" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="finobix-wave-grad-2" x1="100%" y1="50%" x2="0%" y2="50%">
            <stop offset="0%" stopColor="#676b89" stopOpacity="0" />
            <stop offset="30%" stopColor="#375390" stopOpacity="0.28" />
            <stop offset="68%" stopColor="#42c251" stopOpacity="0.30" />
            <stop offset="100%" stopColor="#979db5" stopOpacity="0" />
          </linearGradient>
        </defs>

        <path
          d="M -60 470 C 260 350, 520 590, 820 440 C 1090 305, 1260 470, 1500 390"
          fill="none"
          stroke="url(#finobix-wave-grad-1)"
          strokeWidth="2"
          className="ai-ribbon-stream"
        />
        <path
          d="M -60 510 C 310 610, 580 370, 900 495 C 1150 590, 1300 410, 1500 485"
          fill="none"
          stroke="url(#finobix-wave-grad-2)"
          strokeWidth="1.5"
          className="ai-ribbon-stream"
          style={{ animationDelay: '-4s', animationDuration: '13s' }}
        />
      </svg>

      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="none"
        className="ai-wave-2 absolute inset-0 h-full w-full opacity-40 dark:opacity-35"
      >
        <path
          d="M -40 430 C 320 540, 610 320, 940 455 C 1180 555, 1320 370, 1480 430"
          fill="none"
          stroke="url(#finobix-wave-grad-1)"
          strokeWidth="1.25"
        />
      </svg>

      {/* Crisp theme-matched $ / ₹ / € currency notes */}
      {FLOATING_NOTES.map((note, idx) => (
        <MinimalCurrencyNote key={`${note.symbol}-${idx}-${note.rotation}`} {...note} />
      ))}

      {/* Floating $ / ₹ / £ currency glyphs */}
      {FLOATING_GLYPHS.map((glyph, idx) => (
        <span key={`${glyph.symbol}-${idx}`} className={glyph.className} style={glyph.style}>
          {glyph.symbol}
        </span>
      ))}

      {/* Subtle micro-particles matching Finobix accents */}
      <span
        className="ai-particle absolute top-[24%] left-[18%] h-1.5 w-1.5 rounded-full bg-[#375390]/55 dark:bg-[#7ea6ff]/55"
        style={{ animationDelay: '0s' }}
      />
      <span
        className="ai-particle absolute top-[17%] right-[12%] h-2 w-2 rounded-full bg-[#42c251]/60"
        style={{ animationDelay: '-2.2s', animationDuration: '8.5s' }}
      />
      <span
        className="ai-particle absolute bottom-[24%] left-[25%] h-1.5 w-1.5 rounded-full bg-[#42c251]/55"
        style={{ animationDelay: '-4.1s', animationDuration: '9.5s' }}
      />
      <span
        className="ai-particle absolute right-[24%] bottom-[28%] h-1.5 w-1.5 rounded-full bg-[#20294c]/45 dark:bg-[#98a0be]/55"
        style={{ animationDelay: '-1.5s', animationDuration: '7.5s' }}
      />
    </div>
  );
}
