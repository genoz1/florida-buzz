'use strict';

/**
 * Public Florida Buzz social profiles used by the publishing stack.
 * Keep these as canonical https URLs (no UTM) for footer / schema sameAs.
 */
const SOCIAL_PROFILES = [
  {
    id: 'facebook',
    label: 'Facebook',
    // New Pages use /p/Name-PAGEID/ until a vanity username is claimed.
    href: 'https://www.facebook.com/p/Florida-Buzz-61591508674320/',
  },
  {
    id: 'instagram',
    label: 'Instagram',
    href: 'https://www.instagram.com/floridabuzzonline/',
  },
  {
    id: 'threads',
    label: 'Threads',
    href: 'https://www.threads.net/@floridabuzzonline',
  },
  {
    id: 'pinterest',
    label: 'Pinterest',
    // Disney World Tips Daily (publisher: Florida Buzz / thefloridabuzz.com)
    href: 'https://www.pinterest.com/disneyworldtipsdaily/',
  },
  {
    id: 'youtube',
    label: 'YouTube',
    href: 'https://www.youtube.com/@TheFloridaBuzz',
  },
];

function socialProfileUrls() {
  return SOCIAL_PROFILES.map((p) => p.href);
}

module.exports = {
  SOCIAL_PROFILES,
  socialProfileUrls,
};
