import React from 'react';
import { LiveTvPage } from './LiveTvPage';

export const WatchLivePage: React.FC<{ channelId: string }> = ({ channelId }) => {
  return <LiveTvPage initialChannelId={channelId} />;
};
