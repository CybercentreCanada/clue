import { Button, CircularProgress, Stack } from '@mui/material';
import api from 'api';
import { useMyLocalStorageItem } from 'lib/hooks/useMyLocalStorage';
import { StorageKey } from 'lib/utils/constants';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import useLogin from '../hooks/useLogin';

type OAuthLoginProps = {
  providers: string[];
};

const OAuthLogin = ({ providers }: OAuthLoginProps) => {
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();
  const { doOAuth } = useLogin();
  const setNonce = useMyLocalStorageItem(StorageKey.LOGIN_NONCE)[1];

  const [buttonLoading, setButtonLoading] = useState(false);

  const codeRedemption = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (searchParams.get('code')) {
      setButtonLoading(true);

      if (!codeRedemption.current) {
        codeRedemption.current = doOAuth();
      }

      codeRedemption.current.finally(() => {
        codeRedemption.current = null;
        setButtonLoading(false);
      });
    }
  }, [doOAuth, searchParams]);

  const nonce = useMemo(() => {
    // Generate a cryptographically secure random 16-byte nonce, hex-encoded
    const array = new Uint8Array(16);
    window.crypto.getRandomValues(array);
    return Array.from(array, b => b.toString(16).padStart(2, '0')).join('');
  }, []);

  return (
    <Stack spacing={1}>
      {providers.map(item => (
        <Button
          fullWidth
          key={item}
          variant="contained"
          color="primary"
          disabled={buttonLoading}
          href={api.auth.login.uri(new URLSearchParams({ oauth_provider: item, nonce }))}
          onClick={() => setNonce(nonce)}
          startIcon={buttonLoading && <CircularProgress size={24} />}
        >
          {t('route.login.button.oauth.' + item.replace(/_/g, ' '))}
        </Button>
      ))}
    </Stack>
  );
};

export default OAuthLogin;
