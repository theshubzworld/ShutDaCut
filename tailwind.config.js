/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter"', '"Segoe UI Variable"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Cascadia Code"', 'Consolas', 'monospace'],
      },
      colors: {
        carbon: {
          950: 'rgb(var(--c-950) / <alpha-value>)',
          900: 'rgb(var(--c-900) / <alpha-value>)',
          850: 'rgb(var(--c-850) / <alpha-value>)',
          800: 'rgb(var(--c-800) / <alpha-value>)',
          750: 'rgb(var(--c-750) / <alpha-value>)',
          700: 'rgb(var(--c-700) / <alpha-value>)',
          600: 'rgb(var(--c-600) / <alpha-value>)',
        },
        signal: {
          300: '#FFBE76',
          400: '#FFA447',
          500: '#F28C28',
          600: '#D97416',
        },
        playhead: '#FF6B35',
      },
    },
  },
  plugins: [],
};
