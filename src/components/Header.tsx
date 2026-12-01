import { ArrowLeft } from "lucide-react";

import { ThemeToggle } from "./ThemeToggle";

export const PORTFOLIO_URL = "https://portfolio.51.170.62.89.sslip.io";

/** Marca: una barra cargada vista de frente, con el hueco de la «O» de Open. */
function BrandMark() {
  return (
    <svg viewBox="0 0 28 28" className="h-7 w-7 flex-none" aria-hidden="true">
      <rect x="1" y="1" width="26" height="26" rx="8" fill="var(--accent)" />
      <g fill="none" stroke="var(--accent-ink)" strokeWidth="2.2" strokeLinecap="round">
        <path d="M5.5 14h17" />
        <path d="M8.5 9.5v9M19.5 9.5v9" />
      </g>
      <circle cx="14" cy="14" r="2.6" fill="var(--accent)" stroke="var(--accent-ink)" strokeWidth="1.8" />
    </svg>
  );
}

export function Header() {
  return (
    <header className="nav-pill flex items-center gap-2 px-2.5 py-2 sm:gap-3 sm:px-4">
      <a
        href={PORTFOLIO_URL}
        className="link inline-flex min-h-9 flex-none items-center gap-1 px-1.5 text-xs font-medium sm:text-sm"
      >
        <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
        Portfolio
      </a>

      <span aria-hidden className="h-5 w-px flex-none bg-[color:var(--panel-border)]" />

      <div className="flex min-w-0 items-center gap-2">
        <BrandMark />
        <span className="font-display truncate text-base font-bold tracking-tight sm:text-lg">
          OpenRep
        </span>
      </div>

      <div className="ml-auto flex flex-none items-center">
        <ThemeToggle />
      </div>
    </header>
  );
}
