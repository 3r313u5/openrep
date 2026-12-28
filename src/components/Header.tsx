import { ThemeToggle } from "./ThemeToggle";

export const PORTFOLIO_URL = "https://portfolio.51.170.62.89.sslip.io";

export function Brand({ stacked = false }: { stacked?: boolean }) {
  return (
    <span role="img" aria-label="Set2Sweat" className={`s2s-brand ${stacked ? "s2s-stacked" : ""}`}>
      <span className="s2s-sign" />
      <span className="s2s-word" />
    </span>
  );
}

export function Header({ children, onWelcome }: { children?: React.ReactNode; onWelcome: () => void }) {
  return (
    <header id="inicio" className="nav-pill s2s-header">
      <button type="button" className="s2s-home" aria-label="Set2Sweat · Ver portada" onClick={onWelcome}>
        <Brand />
      </button>
      {children}
      <ThemeToggle />
    </header>
  );
}
