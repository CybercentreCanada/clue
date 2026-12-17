import { FC, memo, useCallback, useEffect, useRef, useState } from 'react';
import { ItemComponentProps } from '../app/AppNotificationService';
import { Feed, FeedItem, parseFeed } from '.';
import { NotificationItem } from './elements/item/NotificationItem';
import { NotificationContainer } from './elements/NotificationContainer';
import { NotificationTopNavButton } from './elements/NotificationTopNavButton';

/**
/**
 * JSON Feed Version 1.1
 * https://www.jsonfeed.org/
 */

type Props = {
  urls: string[];
  notificationItem?: FC<ItemComponentProps> | null;
  inDrawer?: boolean;
  openIfNew?: boolean;
  maxDrawerWidth?: string;
};

export const Notification: FC<Props> = memo(
  ({
    urls = null,
    notificationItem = NotificationItem,
    inDrawer = true,
    openIfNew = false,
    maxDrawerWidth = '500px'
  }) => {
    const [drawer, setDrawer] = useState<boolean>(false);
    const [feeds, setFeeds] = useState<{ [k: string]: Feed } | null>(null);
    const [notifications, setNotifications] = useState<FeedItem[] | null>(null);
    const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

    const lastTimeOpen = useRef<Date>(new Date(0));
    const storageKey = 'notification.lastTimeOpen';

    const onDrawerOpen = useCallback(() => {
      setDrawer(true);
      lastTimeOpen.current = new Date();
    }, []);

    const onDrawerClose = useCallback(() => {
      setDrawer(false);
      localStorage.setItem(storageKey, JSON.stringify(lastTimeOpen.current.valueOf()));
      setNotifications(
        v =>
          v?.map(n => ({ ...n, _isNew: (n.date_published?.valueOf() ?? NaN) > lastTimeOpen.current.valueOf() })) ?? null
      );
    }, [storageKey]);

    const loadLastTimeOpen = useCallback(() => {
      const data = localStorage.getItem(storageKey);
      if (!data) return;

      const value = JSON.parse(data);
      if (typeof value !== 'number') return;

      lastTimeOpen.current = new Date(value);
    }, [storageKey]);

    const fetchFeed = useCallback(
      (url: string = ''): Promise<Feed | null> =>
        new Promise(async (resolve, _reject) => {
          const response = await fetch(url, { method: 'GET' }).catch(err =>
            // eslint-disable-next-line no-console
            console.error(`Notification Area: error caused by URL "${err}`)
          );

          if (!response || response.status >= 400) {
            resolve(null);
            return;
          }

          const textResponse: string = await response.text();
          try {
            const jsonFeed = JSON.parse(textResponse);
            resolve(parseFeed(jsonFeed));
          } catch {
            resolve(null);
          }
          return;
        }),
      []
    );

    const fetchFeeds = useCallback(
      (_urls: string[] = []): Promise<Feed[]> =>
        new Promise(async (resolve, _reject) => {
          if (!_urls || _urls.length === 0) {
            resolve([]);
            return [];
          }
          const _feeds = await Promise.all(_urls.map(url => fetchFeed(url)));
          resolve(_feeds.filter((f): f is Feed => !!f?.items));
        }),
      [fetchFeed]
    );

    useEffect(() => {
      loadLastTimeOpen();
      if (!urls || !Array.isArray(urls) || urls.length === 0) return;

      fetchFeeds(urls).then(_feeds => {
        _feeds = _feeds.map(f => ({ ...f, items: f?.items?.map(i => ({ ...i, external_url: f.feed_url })) }));
        setFeeds(Object.fromEntries(_feeds.map(f => [f?.feed_url, { ...f, items: [] }])));
        const _notifs = _feeds
          .flatMap(f => f?.items)
          .filter(n => (n.date_published?.valueOf() ?? NaN) > new Date().setFullYear(new Date().getFullYear() - 1))
          .sort((a, b) => (b.date_published?.valueOf() ?? NaN) - (a.date_published?.valueOf() ?? NaN))
          .map(n => ({ ...n, _isNew: (n.date_published?.valueOf() ?? NaN) > lastTimeOpen.current.valueOf() }));
        setNotifications(_notifs);
        if (openIfNew && _notifs?.some(n => n._isNew)) {
          onDrawerOpen();
        }
      });
    }, [fetchFeeds, loadLastTimeOpen, onDrawerOpen, openIfNew, urls]);

    useEffect(() => {
      if (feeds === undefined) {
        setStatus('error');
      } else if (feeds && notifications) {
        if (notifications.length === 0) {
          setStatus('error');
        } else {
          setStatus('ready');
        }
      } else {
        setStatus('loading');
      }
      return () => setStatus('loading');
    }, [feeds, notifications]);

    return (
      urls &&
      urls.length !== 0 && (
        <>
          {inDrawer && (
            <NotificationTopNavButton
              drawer={drawer}
              newItems={notifications?.filter(n => n._isNew).length}
              onDrawerOpen={onDrawerOpen}
              onDrawerClose={onDrawerClose}
            />
          )}
          <NotificationContainer
            status={status}
            notifications={notifications}
            drawer={drawer}
            onDrawerOpen={onDrawerOpen}
            onDrawerClose={onDrawerClose}
            ItemComponent={notificationItem}
            inDrawer={inDrawer}
            maxDrawerWidth={maxDrawerWidth}
          />
        </>
      )
    );
  }
);
