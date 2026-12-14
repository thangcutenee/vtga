import { computed, ref } from 'vue';

const mode = ref('system');
let initialized = false;

function applyDomTheme(currentMode) {
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = currentMode === 'dark' || (currentMode === 'system' && prefersDark);
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.dataset.themeMode = currentMode;
  }
}

export function useTheme() {
  if (!initialized && typeof window !== 'undefined') {
    initialized = true;
    try {
      const saved = localStorage.getItem('aov_theme');
      mode.value = saved === 'light' || saved === 'dark' ? saved : 'system';
    } catch {
      mode.value = 'system';
    }
    applyDomTheme(mode.value);

    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (mq?.addEventListener) {
      mq.addEventListener('change', () => {
        if (mode.value === 'system') {
          applyDomTheme('system');
        }
      });
    }
  }

  function setTheme(next) {
    const valid = next === 'light' || next === 'dark' ? next : 'system';
    mode.value = valid;
    try {
      if (valid === 'system') {
        localStorage.removeItem('aov_theme');
      } else {
        localStorage.setItem('aov_theme', valid);
      }
    } catch {
      // ignore storage errors
    }
    applyDomTheme(valid);
  }

  function cycleTheme() {
    const order = ['system', 'light', 'dark'];
    const idx = order.indexOf(mode.value);
    const next = order[(idx + 1) % order.length];
    setTheme(next);
  }

  const themeMeta = computed(() => {
    if (mode.value === 'light') {
      return {
        icon: 'fa-solid fa-sun',
        label: 'Sáng',
        title: 'Giao diện: Sáng',
      };
    }
    if (mode.value === 'dark') {
      return {
        icon: 'fa-solid fa-moon',
        label: 'Tối',
        title: 'Giao diện: Tối',
      };
    }
    return {
      icon: 'fa-solid fa-circle-half-stroke',
      label: 'Hệ thống',
      title: 'Giao diện: Theo hệ thống',
    };
  });

  return {
    mode,
    themeMeta,
    setTheme,
    cycleTheme,
  };
}
