/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#0B0F1E',      // page background — deep blue-black
        ink2: '#141B33',     // panels / cards
        line: '#05070D',     // hard borders
        electric: '#2E5BFF', // primary blue
        blaze: '#FF6B35',    // hot orange accent
        danger: '#FF3B30',   // muted / errors
        paper: '#F4F6FB',    // text
      },
      fontFamily: {
        display: ['"Archivo Black"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        sans: ['"Space Grotesk"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      boxShadow: {
        brut: '8px 8px 0 0 #05070D',
        'brut-sm': '4px 4px 0 0 #05070D',
        'brut-blaze': '6px 6px 0 0 #FF6B35',
        'brut-electric': '6px 6px 0 0 #2E5BFF',
        'brut-red': '6px 6px 0 0 #FF3B30',
      },
    },
  },
  plugins: [],
};
