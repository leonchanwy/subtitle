// 介面用的簡單線條圖示（自己畫的通用圖形，不是任何品牌的標誌）
import type { ReactNode } from "react";

function Svg({ children, size = 24 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

export const IconUpload = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M12 15V4" />
    <path d="m7 9 5-5 5 5" />
    <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
  </Svg>
);

export const IconStyle = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="M7 15h6" />
    <path d="M15 15h2" />
    <path d="M7 12h3" />
    <path d="M12 12h5" />
  </Svg>
);

export const IconMic = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0" />
    <path d="M12 18v3" />
  </Svg>
);

export const IconEye = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);

export const IconDownload = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M12 4v11" />
    <path d="m7 10 5 5 5-5" />
    <path d="M4 20h16" />
  </Svg>
);

/** 橫式螢幕 */
export const IconLandscape = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="2.5" y="5" width="19" height="12" rx="2" />
    <path d="M8 21h8" />
    <path d="M12 17v4" />
    <path d="M7 13.5h6" />
  </Svg>
);

/** 直式手機 */
export const IconPortrait = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
    <path d="M9.5 16h5" />
    <path d="M11 19h2" />
  </Svg>
);

export const IconPause = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M3 12h2l2-5 3 10 3-7 2 4h6" />
  </Svg>
);

export const IconSparkle = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
    <path d="m6 6 2 2M16 16l2 2M6 18l2-2M16 8l2-2" />
  </Svg>
);

export const IconCheck = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="m5 12 4.5 4.5L19 7" />
  </Svg>
);
