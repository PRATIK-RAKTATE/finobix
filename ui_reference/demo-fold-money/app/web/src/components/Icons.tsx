'use client';

import React from 'react';
import {
  AlertTriangle,
  Bike,
  Car,
  Coffee,
  CreditCard,
  Fuel,
  HandCoins,
  Heart,
  Monitor,
  Package,
  Pill,
  Repeat,
  RotateCcw,
  Scissors,
  ShoppingBag,
  ShoppingCart,
  Train,
  User,
  Utensils,
} from 'lucide-react';
import type { BankAccount } from '@/lib/api/types';

export function BrandMark({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
      <circle cx="16" cy="16" r="12.5" stroke="#20294C" strokeWidth="2.2" />
      <path
        d="M16 3.5C19.5 7.5 19.5 24.5 16 28.5"
        stroke="#20294C"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path
        d="M16 11C20.5 11 24 13.5 24 16.5C24 19.5 20.5 22 16 22"
        stroke="#20294C"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function BankEmblem({
  glyph,
  bg,
  size = 22,
}: {
  glyph: BankAccount['badgeGlyph'];
  bg: string;
  size?: number;
}) {
  return (
    <span
      className="inline-flex items-center justify-center shrink-0 rounded-[9999px]"
      style={{ width: size, height: size, backgroundColor: bg }}
      aria-hidden="true"
    >
      {glyph === 'circle' && (
        <svg viewBox="0 0 20 20" className="w-[12px] h-[12px]" fill="none">
          <circle cx="10" cy="8.5" r="3.2" fill="#FFFFFF" />
          <path d="M9.2 11.2h1.6v5.3H9.2z" fill="#FFFFFF" />
        </svg>
      )}
      {glyph === 'triangle' && (
        <svg viewBox="0 0 20 20" className="w-[12px] h-[12px]" fill="none">
          <path d="M10 4L16 15H12.5L10 10.3L7.5 15H4L10 4Z" fill="#FFFFFF" />
        </svg>
      )}
      {glyph === 'ring' && (
        <svg viewBox="0 0 20 20" className="w-[12px] h-[12px]" fill="none">
          <circle cx="10" cy="10" r="5" stroke="#FFFFFF" strokeWidth="2.4" />
          <circle cx="10" cy="10" r="1.6" fill="#FFFFFF" />
        </svg>
      )}
      {glyph === 'bolt' && (
        <svg viewBox="0 0 20 20" className="w-[12px] h-[12px]" fill="none">
          <path d="M5 5h10v3H8.5v2.2h4.8v2.8H8.5V16H5V5Z" fill="#FFFFFF" />
        </svg>
      )}
      {glyph === 'grid' && (
        <svg viewBox="0 0 20 20" className="w-[12px] h-[12px]" fill="none">
          <rect x="4" y="4" width="12" height="12" rx="1.5" stroke="#FFFFFF" strokeWidth="2.4" />
          <rect x="8.2" y="8.2" width="3.6" height="3.6" fill="#FFFFFF" />
        </svg>
      )}
    </span>
  );
}

export function EyeOpenIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M2.5 10C4.3 6.7 7 5 10 5C13 5 15.7 6.7 17.5 10C15.7 13.3 13 15 10 15C7 15 4.3 13.3 2.5 10Z"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <circle cx="10" cy="10" r="2.2" fill="currentColor" />
    </svg>
  );
}

export function EyeClosedIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
      <path
        d="M3 8.5C4.8 11.4 7.2 12.8 10 12.8C12.8 12.8 15.2 11.4 17 8.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path d="M5.5 11.5L4.3 13.5M10 12.8V15M14.5 11.5L15.7 13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function TagCategoryIcon({ tag }: { tag: string | null }) {
  if (!tag) return null;
  const upper = tag.toUpperCase();
  const cls = 'w-[14px] h-[14px] shrink-0 text-[#20294C]';
  if (upper.includes('SELF TRANSFER')) return <Repeat className={cls} strokeWidth={2} />;
  if (upper.includes('FOOD')) return <Coffee className={cls} strokeWidth={2} />;
  if (upper.includes('MEDICAL')) return <Pill className={cls} strokeWidth={2} />;
  if (upper.includes('TRANSPORT')) return <Train className={cls} strokeWidth={2} />;
  if (upper.includes('LENT')) return <HandCoins className={cls} strokeWidth={2} />;
  if (upper.includes('SUBSCRIPTION')) return <Monitor className={cls} strokeWidth={2} />;
  if (upper.includes('CREDIT')) return <CreditCard className={cls} strokeWidth={2} />;
  if (upper.includes('DONATION')) return <Heart className={cls} strokeWidth={2} />;
  if (upper.includes('REFUND')) return <RotateCcw className={cls} strokeWidth={2} />;
  if (upper.includes('HIDDEN')) return <AlertTriangle className={cls} strokeWidth={2} />;
  if (upper.includes('GROCERIES')) return <ShoppingCart className={cls} strokeWidth={2} />;
  if (upper.includes('SHOPPING')) return <ShoppingBag className={cls} strokeWidth={2} />;
  return null;
}

export function SubCategoryGlyph({ icon }: { icon: string }) {
  const cls = 'w-[20px] h-[20px] text-[#20294C]';
  switch (icon) {
    case 'scissors':
      return <Scissors className={cls} strokeWidth={1.8} />;
    case 'monitor':
      return <Monitor className={cls} strokeWidth={1.8} />;
    case 'coffee':
      return <Coffee className={cls} strokeWidth={1.8} />;
    case 'utensils':
      return <Utensils className={cls} strokeWidth={1.8} />;
    case 'bag':
      return <ShoppingBag className={cls} strokeWidth={1.8} />;
    case 'car':
      return <Car className={cls} strokeWidth={1.8} />;
    case 'handshake':
      return <HandCoins className={cls} strokeWidth={1.8} />;
    case 'bike':
      return <Bike className={cls} strokeWidth={1.8} />;
    case 'train':
      return <Train className={cls} strokeWidth={1.8} />;
    case 'fuel':
      return <Fuel className={cls} strokeWidth={1.8} />;
    case 'package':
      return <Package className={cls} strokeWidth={1.8} />;
    case 'user':
      return <User className={cls} strokeWidth={1.8} />;
    default:
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" aria-hidden="true">
          <circle
            cx="12"
            cy="12"
            r="7.5"
            stroke="#20294C"
            strokeWidth="2.2"
            strokeDasharray="3.2 3.2"
          />
        </svg>
      );
  }
}
