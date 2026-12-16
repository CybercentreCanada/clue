import i18n from 'i18n';
import { useEffect, useMemo } from 'react';
import useApp from './useApp';

export type AppLanguageType = {
  isFR: () => boolean;
  isEN: () => boolean;
  toggle: () => void;
};

export default function useAppLanguage(onChange?: (language: 'en' | 'fr') => void): AppLanguageType {
  const { toggleLanguage } = useApp();

  useEffect(() => {
    if (onChange) {
      i18n.on('languageChanged', onChange);
    }
    return () => {
      if (onChange) {
        i18n.off('languageChanged', onChange);
      }
    };
  }, [onChange]);

  return useMemo(
    () => ({ isFR: () => i18n.language === 'fr', isEN: () => i18n.language === 'en', toggle: toggleLanguage }),
    [toggleLanguage]
  );
}
