import { Divider, Stack, useTheme } from '@mui/material';
import { ItemComponentProps } from 'commons/components/app/AppNotificationService';
import { FC, memo } from 'react';
import { FeedItem } from '..';
import { NotificationEndOfPage } from './NotificationEndOfPage';
import { NotificationError } from './NotificationError';
import { NotificationSkeleton } from './NotificationSkeleton';

type NotificationListsProps = {
  notifications: FeedItem[] | null;
  ItemComponent: FC<ItemComponentProps> | null;
  pageSize?: number;
  handleLoading: () => void;
  status: string;
};

export const NotificationItems: FC<NotificationListsProps> = memo(
  ({ notifications = [], handleLoading = () => null, pageSize = 10, ItemComponent = null, status = 'loading' }) => {
    const theme = useTheme();

    return status === 'loading' ? (
      <>
        {Array.from({ length: 3 }).map((_, i) => (
          <NotificationSkeleton key={`skeleton-${i}`} />
        ))}
      </>
    ) : status === 'error' ? (
      <NotificationError />
    ) : (
      status === 'ready' && (
        <>
          <Stack
            direction="column"
            spacing={theme.spacing(1.25)}
            margin={theme.spacing(1.25)}
            divider={<Divider orientation="horizontal" flexItem style={{ width: '100%', alignSelf: 'center' }} />}
          >
            {ItemComponent && notifications?.slice(0, pageSize).map(n => <ItemComponent key={n?.title} item={n} />)}
          </Stack>
          <NotificationEndOfPage
            endOfPage={pageSize >= (notifications?.length ?? 0)}
            onLoading={() => handleLoading()}
          />
        </>
      )
    );
  }
);
