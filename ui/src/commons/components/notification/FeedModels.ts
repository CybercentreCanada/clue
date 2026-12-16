/**
 * JSON Feed Version 1.1
 * https://www.jsonfeed.org/
 */

/***********************************************************************************
 * System Message
 **********************************************************************************/
export type SystemMessage = {
  user: string;
  title: string;
  severity: 'success' | 'info' | 'warning' | 'error';
  message: string;
};

/***********************************************************************************
 * Feed
 **********************************************************************************/
export type Feed = {
  version: string | null;
  title: string | null;
  home_page_url?: string | null;
  feed_url?: string | null;
  description?: string | null;
  user_comment?: string | null;
  next_url?: string | null;
  icon?: string | null;
  favicon?: string | null;
  authors?: Array<FeedAuthor>;
  language?: string | null;
  expired?: boolean;
  hubs?: Array<{ type: string; url: string }>;
  items: Array<FeedItem>;
};

export const DEFAULT_FEED: Feed = {
  version: null,
  title: null,
  home_page_url: null,
  feed_url: null,
  description: null,
  user_comment: null,
  next_url: null,
  icon: null,
  favicon: null,
  authors: [],
  language: null,
  expired: false,
  hubs: [],
  items: []
};

export function parseFeed(feed: any): Feed | null {
  return feed && typeof feed === 'object'
    ? {
        ...DEFAULT_FEED,
        ...feed,
        items: parseFeedItems(feed?.items),
        authors: parseFeedAuthors(feed?.authors)
      }
    : null;
}

/***********************************************************************************
 * Feed Items
 **********************************************************************************/
export type FeedItem = {
  id: string | null;
  url?: string | null;
  external_url?: string | null;
  title?: string | null;
  content_html?: string | null;
  content_text?: string | null;
  content_md?: string;
  summary?: string | null;
  image?: string | null;
  banner_image?: string | null;
  date_published?: Date;
  date_modified?: Date;
  authors?: Array<FeedAuthor>;
  tags?: Array<'new' | 'current' | 'dev' | 'service' | 'blog'>;
  language?: string | null;
  attachments?: Array<FeedAttachment>;
  _isNew: boolean;
};

export const DEFAULT_FEED_ITEM: FeedItem = {
  id: null,
  url: null,
  external_url: null,
  title: null,
  content_html: null,
  content_text: null,
  summary: null,
  image: null,
  banner_image: null,
  date_published: new Date(0),
  date_modified: new Date(0),
  authors: [],
  tags: [],
  language: null,
  attachments: [],
  _isNew: false
};

export function parseFeedItems(items: any): FeedItem[] {
  return items && Array.isArray(items)
    ? items
        .map(item =>
          item && typeof item === 'object'
            ? {
                ...DEFAULT_FEED_ITEM,
                ...item,
                date_published: new Date(item.date_published),
                date_modified: new Date(item.date_modified),
                authors: parseFeedAuthors(item?.authors),
                attachments: parseFeedAttachments(item?.attachments),
                content_html: decodeHTML(item?.content_html)
              }
            : null
        )
        .filter(item => item)
    : [];
}

/***********************************************************************************
 * Feed Author
 **********************************************************************************/
export type FeedAuthor = {
  name?: string | null;
  url?: string | null;
  avatar?: string | null;
};

export const DEFAULT_FEED_AUTHOR: FeedAuthor = {
  name: null,
  url: null,
  avatar: null
};

export function parseFeedAuthors(authors: any): FeedAuthor[] {
  return authors && Array.isArray(authors)
    ? authors
        .map(author => (author && typeof author === 'object' ? { ...DEFAULT_FEED_AUTHOR, ...author } : null))
        .filter(author => author)
    : [];
}

/***********************************************************************************
 * Feed Attachments
 **********************************************************************************/
export type FeedAttachment = {
  url: string | null;
  mime_type: string | null;
  title?: string | null;
  size_in_bytes?: number;
  duration_in_seconds?: number;
};

export const DEFAULT_FEED_ATTACHMENT: FeedAttachment = {
  url: null,
  mime_type: null,
  title: null,
  size_in_bytes: 0,
  duration_in_seconds: 0
};

export function parseFeedAttachments(attachments: any): FeedAttachment[] {
  return attachments && Array.isArray(attachments)
    ? attachments
        .map(attachment =>
          attachment && typeof attachment === 'object' ? { ...DEFAULT_FEED_ATTACHMENT, ...attachment } : null
        )
        .filter(attachment => attachment)
    : [];
}

/***********************************************************************************
 * Feed Utils
 **********************************************************************************/
function decodeHTML(html: string) {
  if (!html || typeof html !== 'string') return '';
  var txt = document.createElement('textarea');
  txt.innerHTML = html;
  return txt.value;
}
