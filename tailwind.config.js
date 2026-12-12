/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        codex: {
          canvas: '#ffffff',
          mist: '#f8f9fb',
          sidebar: '#f4f5f7',
          panel: '#f6f7fa',
          hover: '#eceff4',
          active: '#ffffff',
          border: '#e5e7ee',
          ink: '#0f172a',
          muted: '#64748b'
        },
        brand: {
          50: '#f8fafc',
          100: '#f1f5f9',
          500: '#18181b',
          600: '#09090b'
        }
      },
      boxShadow: {
        '2xs': '0 1px 1px rgba(15, 23, 42, 0.03)',
        row: '0 1px 2px rgba(15, 23, 42, 0.05), 0 0 0 1px rgba(15, 23, 42, 0.05)',
        card: '0 1px 3px rgba(15, 23, 42, 0.04), 0 1px 2px rgba(15, 23, 42, 0.02)',
        bubble: '0 1px 2px rgba(15, 23, 42, 0.04)',
        composer: '0 2px 10px rgba(15, 23, 42, 0.045), 0 1px 2px rgba(15, 23, 42, 0.03)',
        'composer-focus': '0 6px 24px -4px rgba(15, 23, 42, 0.09), 0 0 0 3px rgba(15, 23, 42, 0.05)',
        popover: '0 12px 36px -6px rgba(15, 23, 42, 0.14), 0 2px 8px -2px rgba(15, 23, 42, 0.06)'
      }
    }
  },
  plugins: []
};
