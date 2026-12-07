import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./src/pages/**/*.{ts,tsx}",
    "./src/components/**/*.{ts,tsx}",
    "./src/app/**/*.{ts,tsx}",
  ],
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ctl: "hsl(var(--ctl))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
          // Fundo sólido com texto branco (botões, selos): no escuro é mais escuro que o do texto.
          solid: "hsl(var(--destructive-solid))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        brand: {
          text: "hsl(var(--brand-text))",
          soft: "hsl(var(--brand-soft))",
          border: "hsl(var(--brand-border))",
        },
        side: {
          DEFAULT: "hsl(var(--side))",
          foreground: "hsl(var(--side-foreground))",
          muted: "hsl(var(--side-muted))",
          active: "hsl(var(--side-active))",
          "active-foreground": "hsl(var(--side-active-foreground))",
        },
        tipo: {
          normal: "hsl(var(--tipo-normal))",
          intermedia: "hsl(var(--tipo-intermedia))",
          profunda: "hsl(var(--tipo-profunda))",
          preparacao: "hsl(var(--tipo-preparacao))",
        },
        // Estados da tarefa (ver globals.css): `text-status-porat bg-status-porat-bg`.
        status: {
          porat: "hsl(var(--status-porat))",
          "porat-bg": "hsl(var(--status-porat-bg))",
          naoat: "hsl(var(--status-naoat))",
          "naoat-bg": "hsl(var(--status-naoat-bg))",
          atrib: "hsl(var(--status-atrib))",
          "atrib-bg": "hsl(var(--status-atrib-bg))",
          curso: "hsl(var(--status-curso))",
          "curso-bg": "hsl(var(--status-curso-bg))",
          conc: "hsl(var(--status-conc))",
          "conc-bg": "hsl(var(--status-conc-bg))",
          canc: "hsl(var(--status-canc))",
          "canc-bg": "hsl(var(--status-canc-bg))",
          foreground: "hsl(var(--status-foreground))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      fontFamily: {
        sans: ["var(--font-geist-sans)", "system-ui", "sans-serif"],
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};

export default config;
