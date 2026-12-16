import { Add } from '@mui/icons-material';
import { Chip, Grid, IconButton, TableCell, TableRow } from '@mui/material';
import useClueConfig from 'lib/hooks/useClueConfig';
import useMyLocalStorage from 'lib/hooks/useMyLocalStorage';
import { StorageKey } from 'lib/utils/constants';
import { dayjs } from 'lib/utils/time';
import type { ClueUser } from 'models/entities/ClueUser';
import type { FC } from 'react';
import { useMemo } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import EditRow from './EditRow';
import SettingsSection from './SettingsSection';

const APIKEY_LABELS = {
  R: 'apikey.read',
  W: 'apikey.write',
  E: 'apikey.extended',
  I: 'apikey.impersonate'
};

const SecuritySection: FC<{
  user: ClueUser;
  editPassword?: (password: string) => Promise<void>;
  addApiKey?: () => void;
  removeApiKey?: (apiKey: [string, string[], string]) => Promise<void>;
  editQuota?: (quote?: string) => Promise<void>;
}> = ({ user, editPassword, addApiKey, removeApiKey, editQuota }) => {
  const { t } = useTranslation();
  const { get } = useMyLocalStorage();
  const { config } = useClueConfig();
  const isOAuth = useMemo(() => get<string>(StorageKey.APP_TOKEN)?.includes('.'), [get]);
  const auth = config.configuration?.auth;
  const allowApiKeys = !!(auth && 'allow_apikeys' in auth && auth.allow_apikeys);

  return (
    <SettingsSection title={t('page.settings.security.title')} colSpan={3}>
      {!isOAuth && editPassword && (
        <EditRow
          titleKey="page.settings.security.table.password"
          value="●●●●●●●●●●●"
          onEdit={editPassword}
          type="password"
        />
      )}
      {allowApiKeys && (
        <TableRow sx={{ cursor: 'pointer' }}>
          <TableCell style={{ whiteSpace: 'nowrap' }}>{t('page.settings.security.table.apikeys')}</TableCell>
          <TableCell width="100%">
            <Grid container spacing={1}>
              {user?.apikeys?.map(apiKey => (
                <Grid item key={apiKey[0]}>
                  <Chip
                    label={
                      apiKey[0].toLocaleLowerCase() +
                      (apiKey[1].length > 0
                        ? ` (${apiKey[1].map(permission => t(APIKEY_LABELS[permission])).join(', ')})`
                        : '')
                    }
                    style={{
                      backgroundColor: dayjs.utc(apiKey[2]).isBefore(dayjs().utc()) ? 'orange' : 'default'
                    }}
                    onDelete={removeApiKey ? () => removeApiKey(apiKey) : undefined}
                  />
                </Grid>
              ))}
              {user?.apikeys && user.apikeys.length < 1 && (
                <Grid item>
                  <Trans i18nKey="none" />
                </Grid>
              )}
            </Grid>
          </TableCell>
          <TableCell align="right">
            {addApiKey && (
              <IconButton onClick={addApiKey}>
                <Add fontSize="small" />
              </IconButton>
            )}
          </TableCell>
        </TableRow>
      )}
      <EditRow
        titleKey="page.settings.security.table.apiquota"
        descriptionKey="page.settings.security.table.apiquota.description"
        value={user?.api_quota}
        validate={value => !!value && /^[0-9]*$/m.test(value.toString())}
        type="number"
        onEdit={editQuota}
      />
    </SettingsSection>
  );
};

export default SecuritySection;
