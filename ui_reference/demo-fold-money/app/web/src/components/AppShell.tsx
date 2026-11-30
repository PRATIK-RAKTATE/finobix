'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  CreditCard,
  Home,
  Landmark,
  LogOut,
  ReceiptText,
  Sparkles,
  UserCircle2,
} from 'lucide-react';
import { useAppStore } from '@/lib/api/store';
import { BrandMark, EyeClosedIcon, EyeOpenIcon } from './Icons';

const NAV_ITEMS = [
  { href: '/', label: 'HOME', icon: Home },
  { href: '/transactions', label: 'TRANSACTIONS', icon: ReceiptText },
  { href: '/credit-cards', label: 'CREDIT CARDS', icon: CreditCard },
  { href: '/banks', label: 'BANKS', icon: Landmark },
];

export function OnboardingCarousel() {
  const { hydrated, onboardingDone, completeOnboarding } = useAppStore();
  const [step, setStep] = useState(0);

  if (!hydrated || onboardingDone) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Kova Web"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(32,41,76,0.35)] backdrop-blur-[6px] p-[16px]"
    >
      <div className="w-[90vw] md:w-[647px] h-[540px] md:h-[476px] rounded-[16px] bg-white shadow-card p-[24px] flex flex-col items-center justify-between relative overflow-hidden">
        <svg
          viewBox="0 0 647 160"
          className="w-full h-[140px] pointer-events-none"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M0 110 C 90 110, 140 60, 220 90 C 300 120, 390 40, 480 85 C 550 115, 600 40, 647 35"
            stroke="#DDDFE9"
            strokeWidth="1.5"
          />
          {step === 0 && (
            <g transform="translate(230, 18)">
              <rect x="28" y="8" width="120" height="86" rx="8" fill="#FFFFFF" stroke="#20294C" strokeWidth="2.5" />
              <rect x="40" y="20" width="96" height="62" rx="4" fill="#F0F1F5" />
              <rect x="8" y="94" width="160" height="16" rx="4" fill="#42C251" fillOpacity="0.65" stroke="#20294C" strokeWidth="2.5" />
              <path d="M168 94 V 66 C 168 52, 188 52, 188 66 V 94" stroke="#20294C" strokeWidth="2" />
            </g>
          )}
          {step === 1 && (
            <g transform="translate(205, 44)">
              <rect x="0" y="6" width="100" height="44" rx="8" fill="#FFFFFF" stroke="#C7CBDB" strokeWidth="1.5" />
              <circle cx="32" cy="28" r="7" fill="#676B89" />
              <rect x="115" y="10" width="52" height="36" rx="4" fill="#FFFFFF" stroke="#20294C" strokeWidth="2" />
              <text x="141" y="33" textAnchor="middle" fill="#20294C" fontSize="14" fontWeight="600">shift</text>
              <text x="177" y="33" textAnchor="middle" fill="#676B89" fontSize="14">+</text>
              <rect x="188" y="10" width="44" height="36" rx="4" fill="#FFFFFF" stroke="#20294C" strokeWidth="2" />
              <text x="210" y="33" textAnchor="middle" fill="#20294C" fontSize="14" fontWeight="600">d</text>
            </g>
          )}
          {step === 2 && (
            <g transform="translate(245, 22)">
              <circle cx="80" cy="54" r="36" stroke="#20294C" strokeWidth="2.5" fill="#FFFFFF" />
              <ellipse cx="96" cy="40" rx="22" ry="15" transform="rotate(-35 96 40)" fill="#42C251" fillOpacity="0.65" stroke="#20294C" strokeWidth="2.5" />
              <circle cx="62" cy="70" r="14" stroke="#20294C" strokeWidth="2.2" fill="none" />
            </g>
          )}
        </svg>

        <div className="text-center max-w-[460px]">
          <div className="text-[14px] font-semibold uppercase tracking-[0.56px] text-[#676B89] mb-[8px]">
            {step === 0 && 'WELCOME TO KOVA WEB!'}
            {step === 1 && "SOMEONE'S LOOKING OVER YOUR SHOULDER?"}
            {step === 2 && "IT'S JUST A PREVIEW!"}
          </div>
          <p className="text-[20px] leading-[30px] text-[#20294C]">
            {step === 0 &&
              'Explore, understand & manage your finances on a screen larger than 6 and a half inches.'}
            {step === 1 &&
              "Mask your real data with fake data using the 'Hide' button in the navigation bar or Shift + D shortcut."}
            {step === 2 &&
              'This reference web workspace runs locally with interactive mock accounts, budgets, and ledgers.'}
          </p>
        </div>

        <div className="flex items-center gap-[10px]">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            className={`h-[52px] px-[18px] rounded-[8px] border border-[#C7CBDB] bg-white shadow-control text-[14px] font-bold uppercase tracking-[0.56px] flex items-center gap-[8px] transition ${
              step === 0
                ? 'text-[#C7CBDB] cursor-not-allowed'
                : 'text-[#0A2D67] hover:border-[#375390]'
            }`}
          >
            <ArrowLeft className="w-[16px] h-[16px]" />
            BACK
          </button>

          {step < 2 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.min(2, s + 1))}
              className="h-[52px] px-[20px] rounded-[8px] border border-[#C7CBDB] bg-white shadow-control text-[14px] font-bold uppercase tracking-[0.56px] text-[#0A2D67] hover:border-[#375390] flex items-center gap-[8px] transition"
            >
              <ArrowRight className="w-[16px] h-[16px]" />
              NEXT
            </button>
          ) : (
            <button
              type="button"
              onClick={completeOnboarding}
              className="h-[52px] px-[20px] rounded-[8px] border border-[#C7CBDB] bg-white shadow-control text-[14px] font-bold uppercase tracking-[0.56px] text-[#0A2D67] hover:border-[#375390] flex items-center gap-[8px] transition"
            >
              <Sparkles className="w-[16px] h-[16px]" />
              DIVE IN
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function TopNavBar() {
  const pathname = usePathname();
  const { hideData, toggleHideData, resetOnboarding, resetAllDemoData, darkMode, toggleDarkMode } =
    useAppStore();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const isActive = (href: string) => {
    if (href === '/') return pathname === '/';
    return pathname.startsWith(href);
  };

  return (
    <header className="kova-container px-[16px] min-[1336px]:px-0 pt-[39px] pb-[4px]">
      <div className="flex items-center justify-between gap-[12px] overflow-x-auto pb-[4px]">
        <div className="flex items-center gap-[8px] shrink-0">
          <div className="p-[10px] rounded-[9999px] bg-[rgba(230,231,238,0.5)] w-fit">
            <Link href="/" className="block w-[32px] h-[32px]" aria-label="Kova Home">
              <BrandMark className="w-[32px] h-[32px]" />
            </Link>
          </div>

          <div className="p-[8px] rounded-[8px] bg-[rgba(230,231,238,0.5)]">
            <button
              type="button"
              onClick={toggleHideData}
              aria-label="Show Fake Data"
              aria-pressed={hideData}
              title="Toggle masked demo values (Shift + D)"
              className="w-[92px] h-[36px] rounded-[4px] bg-white shadow-subtle px-[8px] flex items-center justify-between text-[#676B89] hover:text-[#20294C] transition"
            >
              <EyeOpenIcon className={`w-[16px] h-[16px] ${!hideData ? 'text-[#20294C]' : 'text-[#979DB5]'}`} />
              <span className="w-[26px] h-[14px] rounded-[9999px] bg-[#C7CBDB] p-[2px] flex items-center transition">
                <span
                  className={`w-[10px] h-[10px] rounded-[9999px] transition-transform ${
                    hideData ? 'translate-x-[12px] bg-[#20294C]' : 'translate-x-0 bg-[#676B89]'
                  }`}
                />
              </span>
              <EyeClosedIcon className={`w-[16px] h-[16px] ${hideData ? 'text-[#20294C]' : 'text-[#979DB5]'}`} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-[8px] shrink-0">
          <nav
            aria-label="Primary navigation"
            className="p-[8px] rounded-[8px] bg-[rgba(230,231,238,0.5)] flex items-center gap-[8px]"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`min-h-[36px] py-[4px] px-[14px] rounded-[4px] text-[14px] leading-[20px] font-semibold uppercase tracking-[0.56px] flex items-center gap-[8px] transition ${
                    active
                      ? 'bg-[#20294C] text-white shadow-control'
                      : 'bg-white text-[#20294C] shadow-subtle hover:shadow-control'
                  }`}
                >
                  <Icon className="w-[16px] h-[16px] shrink-0" strokeWidth={1.8} />
                  <span className="whitespace-nowrap md:whitespace-normal md:max-w-[78px] lg:max-w-none lg:whitespace-nowrap leading-[16px] text-left">
                    {item.label}
                  </span>
                </Link>
              );
            })}
          </nav>

          <div className="relative" ref={menuRef}>
            <div className="p-[10px] rounded-[9999px] bg-[rgba(230,231,238,0.5)]">
              <button
                type="button"
                onClick={() => setMenuOpen((o) => !o)}
                aria-label="Open user menu"
                aria-expanded={menuOpen}
                className="w-[32px] h-[32px] rounded-[9999px] flex items-center justify-center text-[#20294C] hover:opacity-80 transition"
              >
                <UserCircle2 className="w-[28px] h-[28px]" strokeWidth={1.6} />
              </button>
            </div>

            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-[8px] w-[264px] rounded-[8px] border border-[#DDDFE9] bg-white shadow-popover z-50 overflow-hidden"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    toggleDarkMode();
                    setMenuOpen(false);
                  }}
                  className="w-full px-[16px] py-[12px] text-left text-[14px] font-semibold uppercase tracking-[0.56px] text-[#20294C] hover:bg-[#F0F1F5] border-b border-[#DDDFE9] flex items-center justify-between"
                >
                  <span>{darkMode ? 'LIGHT APPEARANCE' : 'DARK APPEARANCE'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    resetOnboarding();
                    setMenuOpen(false);
                  }}
                  className="w-full px-[16px] py-[12px] text-left text-[14px] font-semibold uppercase tracking-[0.56px] text-[#20294C] hover:bg-[#F0F1F5] border-b border-[#DDDFE9] flex items-center gap-[10px]"
                >
                  <LogOut className="w-[16px] h-[16px]" />
                  <span>REPLAY TOUR</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    resetAllDemoData();
                    setMenuOpen(false);
                  }}
                  className="w-full px-[16px] py-[12px] text-left text-[14px] font-semibold uppercase tracking-[0.56px] text-[#20294C] hover:bg-[#F0F1F5] flex items-center gap-[10px]"
                >
                  <LogOut className="w-[16px] h-[16px]" />
                  <span>RESET DEMO DATA</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

export function DemoFooterBar() {
  const [infoOpen, setInfoOpen] = useState(false);

  return (
    <div className="fixed bottom-0 inset-x-0 z-40 h-[56px] bg-[#DDDFE9] border-t border-[#C7CBDB] px-[24px] min-[1336px]:px-[48px] flex items-center justify-between">
      <span className="text-[17px] leading-[24px] font-normal text-[#20294C]">Kova demo</span>
      <div className="relative">
        <button
          type="button"
          onClick={() => setInfoOpen((o) => !o)}
          className="h-[40px] px-[18px] rounded-[8px] bg-[#20294C] text-white text-[17px] leading-[24px] font-medium hover:bg-[#0A2D67] transition"
        >
          Export Data
        </button>
        {infoOpen && (
          <div className="absolute bottom-[50px] right-0 w-[260px] rounded-[12px] border border-[#DDDFE9] bg-white p-[14px] shadow-popover text-[14px] text-[#20294C]">
            <p className="font-semibold mb-[4px]">Kova Finance Demo</p>
            <p className="text-[#676B89] text-[14px] mb-[10px]">
              Use Export on Transactions or Download Statement on Banks for CSV exports.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setInfoOpen(false)}
                className="text-[14px] font-semibold text-[#0A2D67]"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col dottedBg pb-[84px]">
      <TopNavBar />
      <main className="flex-1 kova-container px-[16px] min-[1336px]:px-0">
        {children}
      </main>
      <OnboardingCarousel />
      <DemoFooterBar />
    </div>
  );
}
