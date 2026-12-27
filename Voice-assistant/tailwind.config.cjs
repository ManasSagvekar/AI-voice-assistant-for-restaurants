module.exports = {
  content: ['./client/**/*.{js,jsx}', './customer-app/**/*.{js,jsx,html}', './staff-app/**/*.{js,jsx,html}'],

    theme: {
      extend: {
        // The whole palette. Use these names rather than one-off hex values, so every screen shares one set of colours.
        colors: {
          cream: '#FAF8F5', ink: '#1A1A1A', sand: '#F2EDE5', muted: '#6E665C', char: '#1F1C18',
          line: { DEFAULT: '#E7DFD3', dark: '#CFC6B8' },
          gold: { DEFAULT: '#C89547', dark: '#9E7330', light: '#E9D6B0', wash: '#F7EEDF' },
          veg: { DEFAULT: '#2F7D4F', bright: '#5FBF85', light: '#9FD8B4', line: '#A9D2B8', wash: '#E8F3EC' },
          nonveg: '#A23B2A',
          danger: { DEFAULT: '#B5462E', dark: '#8A2E1C', deep: '#5E2014', line: '#E6B4A8', wash: '#FBEAE6' },
          amber: { DEFAULT: '#E8A84C', light: '#F3C27A', dark: '#7A4B06', deep: '#5A3604', line: '#EBC88F', soft: '#FFE7B8', wash: '#FFF4E5' },
          live: '#E0705A', // the microphone while it listens
        },
        // Shadows tinted with the warm ink of the palette instead of plain black.
        boxShadow: {
          sm: '0 1px 2px 0 rgb(60 40 10 / 0.06)',
          DEFAULT: '0 1px 3px 0 rgb(60 40 10 / 0.10), 0 1px 2px -1px rgb(60 40 10 / 0.10)',
          md: '0 4px 6px -1px rgb(60 40 10 / 0.10), 0 2px 4px -2px rgb(60 40 10 / 0.10)',
          lg: '0 10px 15px -3px rgb(60 40 10 / 0.12), 0 4px 6px -4px rgb(60 40 10 / 0.10)',
          xl: '0 20px 25px -5px rgb(60 40 10 / 0.14), 0 8px 10px -6px rgb(60 40 10 / 0.10)',
          '2xl': '0 25px 50px -12px rgb(60 40 10 / 0.28)',
        },
        fontFamily: {
          serif: ['"Playfair Display"', 'Georgia', '"Times New Roman"', 'serif'],
          sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
          mono: ['"JetBrains Mono"', 'ui-monospace', 'Menlo', 'monospace'],
        },
      },
    },

};
