const INSTAGRAM_HEADERS = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.8',
  'cache-control': 'no-cache',
  pragma: 'no-cache',
  priority: 'u=0, i',
  'sec-ch-ua': '"Chromium";v="146", "Not-A.Brand";v="24", "Brave";v="146"',
  'sec-ch-ua-full-version-list': '"Chromium";v="146.0.0.0", "Not-A.Brand";v="24.0.0.0", "Brave";v="146.0.0.0"',
  'sec-ch-ua-mobile': '?1',
  'sec-ch-ua-model': '"iPhone"',
  'sec-ch-ua-platform': '"iOS"',
  'sec-ch-ua-platform-version': '"18.5"',
  'sec-fetch-dest': 'document',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-site': 'none',
  'sec-fetch-user': '?1',
  'sec-gpc': '1',
  'upgrade-insecure-requests': '1',
  'user-agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  'x-ig-app-id': '936619743392459',
  'x-requested-with': 'XMLHttpRequest',
  'x-asbd-id': '129477',
  referer: 'https://www.instagram.com/',
  origin: 'https://www.instagram.com',
};

export function buildProxyUrl(settings) {
  const { proxyType, proxyHost, proxyPort, proxyUsername, proxyPassword } = settings;

  if (!proxyType || proxyType === 'none' || !proxyHost || !proxyPort) {
    return null;
  }

  const scheme = proxyType === 'socks5' ? 'socks5' : 'http';
  let proxyUrl = `${scheme}://`;

  if (proxyUsername && proxyPassword) {
    proxyUrl += `${encodeURIComponent(proxyUsername)}:${encodeURIComponent(proxyPassword)}@`;
  }

  proxyUrl += `${proxyHost}:${proxyPort}`;
  return proxyUrl;
}

export function getFetchOptions(settings) {
  const options = {
    headers: INSTAGRAM_HEADERS,
  };

  const proxyUrl = buildProxyUrl(settings);
  if (proxyUrl) {
    options.proxy = proxyUrl;
  }

  return options;
}

// Gopeed only shows MessageError to the user; any other error is swallowed and
// Gopeed falls back to downloading the page itself as an HTML file.
export function userError(message) {
  return typeof MessageError === 'function' ? new MessageError(message) : new Error(message);
}

// Logged-out /reel/ pages carry no media data, while /reels/ pages embed a
// reels feed that starts with the requested reel, so always fetch the latter.
export function buildReelsUrl(shortcode) {
  return `https://www.instagram.com/reels/${shortcode}/`;
}

// The page holds several ScheduledServerJS/RelayPrefetchedStreamCache scripts
// (e.g. a landing dialog query before the reels feed query), so parse them all.
export function extractRelayData(html) {
  const scriptRegex = /<script[^>]*>([\s\S]*?)<\/script>/gi;
  const results = [];
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    const content = match[1];
    if (!content.includes('ScheduledServerJS') || !content.includes('RelayPrefetchedStreamCache')) {
      continue;
    }
    const jsonStart = content.indexOf('{');
    const jsonEnd = content.lastIndexOf('}');
    if (jsonStart === -1 || jsonEnd === -1) continue;
    try {
      results.push(JSON.parse(content.substring(jsonStart, jsonEnd + 1)));
    } catch (e) {
      // Not every matching script is plain JSON; skip the ones that are not.
    }
  }
  return results;
}

export async function fetchPostData(shortcode, settings) {
  const fetchOptions = getFetchOptions(settings);
  const response = await fetch(buildReelsUrl(shortcode), fetchOptions);

  if (!response.ok) {
    throw userError(`Instagram request failed with status ${response.status}`);
  }

  const html = await response.text();
  const relayData = extractRelayData(html);

  if (relayData.length === 0) {
    throw userError(
      'Could not find reel data on the Instagram page. The page structure may have changed or login is required.'
    );
  }

  const mediaItems = parseMediaItems(relayData);
  const seen = new Set();
  const targetItems = mediaItems.filter((item) => {
    if (item.code !== shortcode) return false;
    const key = item.id || item.videos[0]?.url || item.images[0]?.url;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (targetItems.length === 0) {
    throw userError(
      mediaItems.length === 0
        ? 'No media found on the Instagram page. The page structure may have changed or login is required.'
        : `Reel ${shortcode} was not found on the Instagram page. It may be private or removed.`
    );
  }

  return targetItems;
}

export function parseMediaItems(data) {
  const mediaItems = [];
  const searchForMedia = (obj, parentCode) => {
    if (!obj || typeof obj !== 'object') return;

    if (Array.isArray(obj)) {
      for (const item of obj) {
        searchForMedia(item, parentCode);
      }
      return;
    }

    // Carousel children have no code of their own, so they inherit the parent's.
    if (obj.carousel_media && Array.isArray(obj.carousel_media)) {
      for (const item of obj.carousel_media) {
        searchForMedia(item, obj.code || parentCode);
      }
      return;
    }

    if (obj.video_versions && Array.isArray(obj.video_versions)) {
      const item = {
        id: obj.pk || obj.id || '',
        code: obj.code || parentCode || '',
        username: obj.user?.username || '',
        videos: obj.video_versions.map((v) => ({
          url: v.url,
          width: v.width,
          height: v.height,
          type: v.type,
        })),
        images: [],
        caption: obj.caption?.text || '',
      };

      if (obj.image_versions2?.candidates) {
        item.images = obj.image_versions2.candidates.map((c) => ({
          url: c.url,
          width: c.width,
          height: c.height,
        }));
      }

      mediaItems.push(item);
      return;
    }

    if (obj.image_versions2?.candidates) {
      mediaItems.push({
        id: obj.pk || obj.id || '',
        code: obj.code || parentCode || '',
        username: obj.user?.username || '',
        videos: [],
        images: obj.image_versions2.candidates.map((c) => ({
          url: c.url,
          width: c.width,
          height: c.height,
        })),
        caption: obj.caption?.text || '',
      });
      return;
    }

    for (const key of Object.keys(obj)) {
      searchForMedia(obj[key], parentCode);
    }
  };

  searchForMedia(data);
  return mediaItems;
}

export function extractShortcode(url) {
  const patterns = [
    /instagram\.com\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/,
    /instagr\.am\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/,
  ];

  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) {
      return match[1];
    }
  }
  return null;
}

export function getBestVideo(videos) {
  if (!videos || videos.length === 0) return null;
  return videos.reduce((best, current) => {
    const bestPixels = (best.width || 0) * (best.height || 0);
    const currentPixels = (current.width || 0) * (current.height || 0);
    return currentPixels > bestPixels ? current : best;
  });
}

export function getBestImage(images) {
  if (!images || images.length === 0) return null;
  return images.reduce((best, current) => {
    const bestPixels = (best.width || 0) * (best.height || 0);
    const currentPixels = (current.width || 0) * (current.height || 0);
    return currentPixels > bestPixels ? current : best;
  });
}
