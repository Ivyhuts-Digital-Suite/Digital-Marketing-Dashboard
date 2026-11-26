'use client';

import { ApiBaseContext } from './api';
import { VideoDiscoverPage } from './discover';

/** The shared opportunity page, pointed at the UGC API (creator-led ideas instead of produced-video ideas). */
export function UgcDiscoverPage() {
  return (
    <ApiBaseContext.Provider value="/ugc">
      <VideoDiscoverPage ugc />
    </ApiBaseContext.Provider>
  );
}
