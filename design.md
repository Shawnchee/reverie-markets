# Design Spec: dream.trade

> Scanned 3 Dec 2026 (home, terms, privacy) as a **style reference** for Reverie's landing page
> and dev docs. We reuse the visual language: layout, type pairing, motion and restraint. We do
> not reuse Dream's name, logo, copy, phone mock-up or assets.

## Overview
A single-screen, very sparse landing page. One giant serif headline, one product visual
(a phone mock-up) floating in a soft blue radial glow, and one pill-shaped pair of CTAs. The
canvas is a light warm grey (#eeeeee) with black text. The content pages (terms, privacy) flip to
a dark #141414 canvas with white text. The feel is quiet and editorial: there is almost nothing on
the page. The motion is one choreographed entrance: the visual sharpens from a blur, the glow fades
in, then the glow "breathes".

## Layout System
- **Home:**
  - one centred column; header 48px tall, static (not sticky), with a transparent background
  - logo at top left (16px inset); four 48px circular icon buttons at top right with ~10px gaps
  - headline at about y = 90–240px, centred, two lines; visual below it at max-h 930px with the transform origin at the bottom; CTA pill at about y = 830px; a one-line footer below that
  - flex everywhere (17 flex sections, 0 grids)
- **Content pages (terms, privacy):**
  - left-aligned column with an 80px side inset (on 1440px) and a full-width text measure
  - logo at the top; H1 at about y = 110px; sections separated by about 64px
- **Spacing:** Tailwind's 4px scale (`--spacing: .25rem`). Container tokens go up to `--container-7xl: 80rem`.

## Typography
| Role | Family | Size | Weight | Line height | Letter spacing |
|------|--------|------|--------|-------------|----------------|
| Display / H1 (home) | Instrument Serif | 72px | 400 | 79.2px (1.1) | normal |
| H1 (content pages) | Instrument Serif | 48px | 600 | 48px | 1.2px |
| Heading / H2 | Geist | 24px | 600 | 32px | normal |
| H3 | Geist | 20px | 500 | 28px | normal |
| Body / li | Geist | 16px | 400 | 26px | normal |
| Links / UI | Geist | 16px | 400 | 24px | normal |
| Footer / small | Geist | 14px (`--text-sm`) | 400 | 20px | normal |

Fonts are self-hosted through `next/font` (`--font-geist-sans`; Instrument Serif via @font-face).
Mono falls back to `ui-monospace, SFMono-Regular, Menlo…`.

## Color Palette
| Swatch (hex) | Role | Usage count |
|--------------|------|-------------|
| #ffffff | text on dark pages; CTA pill background | 419 |
| #000000 | text on the light home page | 58 |
| #141414 | dark page background (`--background`) | 3 |
| #eeeeee | light home background | 1 |
| radial #719cd6 at 55% → 22% → transparent | the glow behind the visual | — |
| #1bfff0 at 10% | hover tint (cyan accent) | — |

Hover overlays are alpha layers, not new colours: `black/5`, `black/8`, `white/3`, `white/5`,
`white/10`, `white/15`, `white/80`.

### Design tokens (CSS custom properties)
| Token | Value | Role |
|-------|-------|------|
| --background | #141414 | dark canvas |
| --foreground | #fff | dark text |
| --glass-shadow | inset 0 0 0 1px #ffffff0d, inset 0 2px 2px -2px #fff6, inset 0 -2px 2px -2px #fff3 | glass edge on pills |
| --radius-3xl | 1.5rem | large radii (pills use a full radius) |
| --default-transition-duration | .15s | all hovers |
| --default-transition-timing-function | cubic-bezier(.4,0,.2,1) | all hovers |
| --blur-xs / --blur-sm | 4px / 8px | glass |

## Components
- **Header:**
  - logo mark plus a sans wordmark (Geist, about 24px, medium)
  - right side: circular icon buttons, 48px, background black/5 on the light page (about #e2e2e2 rendered), hover black/8 with a .15s transition
  - see `pages/home/desktop.png`
- **Hero headline:** Instrument Serif at 72px, black, centred, two lines, ending in a full stop. The serif's tight letterforms make it look condensed.
- **Hero visual:**
  - a product visual (theirs is a phone) centred on a radial glow
  - glow: `radial-gradient(circle, #719cd68c, #719cd638 35%, transparent 68%)`, about 700px across
- **CTA pill:**
  - outer container is white, fully rounded, with about 6px padding and a soft shadow
  - holds two inner pills (background black/5, about 216×48, fully rounded, 16px Geist, with an icon)
  - hover: `hover:scale-105` with a .15s transition
- **Footer:** one centred line of 14px grey text: "© year Company · Terms · Privacy · Contact". The links use opacity-50, rising to 100 on hover (.15s).
- **Content page:** dark #141414, white text, serif H1, Geist H2 and body at a 26px line height (`pages/terms/desktop.png`).

## Animation & Motion
Libraries detected: none. Tailwind plus the Web Animations API (3 choreographed animations).

- **Visual: blur in.** Trigger: load. Duration 1500ms, delay 500ms, easing `cubic-bezier(0.16, 1, 0.3, 1)`, fill both. Keyframes: `0%: filter blur(10px) → 100%: blur(0px)`. Transform origin: bottom.
- **Glow: fade in.** Trigger: load. Duration 1600ms, delay 700ms, same easing. Keyframes: `0%: opacity 0 → 33%: 1 → 67%: 0.85 → 100%: 1`.
- **Glow: breathe.** Trigger: load, then it loops. Duration 7000ms, delay 2400ms, `ease-in-out`, infinite. Keyframes: `0%: opacity 1 → 50%: 0.8 → 100%: 1`.
- **Hover:** `scale 105%` on CTA groups, and opacity 50→100 on footer links. The rest is colour and background tints, all at .15s with `cubic-bezier(.4,0,.2,1)`.
- **Utility keyframes:** `skeleton` (background-position 100% → -100%), `spin` (1s linear), `pulse` (2s, opacity 0.5 at 50%).

## Responsive Behavior
- **768px:** same layout. The headline stays two lines at about 64px; the visual and CTA pill scale down. The header keeps its icon buttons.
- **390px:** the wordmark is hidden (mark only), and the icon buttons shrink to about 40px. The headline is about 40px on two lines. The CTA labels drop "Download on" and keep only the platform names. The footer sits below the fold.

## Assets & References
- Screenshots: `design-scan-output/dream.trade/pages/{home,terms,privacy}/`
- og:image `https://dream.trade/images/og.jpg`; favicon at `/favicon.ico`. Neither is reused.

## Implementation Notes
- Next.js App Router plus Tailwind v4: `next/font/google` for Geist and Instrument Serif, bound to `--font-sans` and `--font-serif`.
- Motion: CSS keyframes are enough. The three WAAPI animations map to `@keyframes` with the exact durations, delays and easings above. Honour `prefers-reduced-motion` by disabling the blur and the breathing.
- Tailwind theme: `--color-canvas: #eeeeee`, `--color-ink: #000`, `--color-night: #141414`, `--glow: radial-gradient(circle, #719cd68c, #719cd638 35%, transparent 68%)`.
