import React from 'react';

export const FounderCard: React.FC = () => (
  <article className="fx-founder">
    <div className="fx-founder-head">
      <img src="/founder.jpg" alt="Rams, founder of Kestrel Desk" className="fx-founder-photo" />
      <div>
        <p className="fx-founder-role">Dev · Founder</p>
        <h2>Rams</h2>
        <p className="fx-founder-handle">@tevada224</p>
      </div>
    </div>
    <a href="https://www.tiktok.com/@tevada224" target="_blank" rel="noopener noreferrer" className="fx-founder-tiktok">
      <img src="/founder-tiktok.jpg" alt="Rams TikTok profile, @tevada224" />
      <span>Follow on TikTok</span>
    </a>
  </article>
);
