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

/** 耳朵：要用聽的 */
export const IconEar = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M7 9a5 5 0 0 1 10 0c0 4-4 4.5-4 8a3 3 0 0 1-5.5 1.7" />
    <path d="M10 9a2 2 0 0 1 4 0c0 1.6-1.6 1.9-1.6 3.4" />
  </Svg>
);
export const IconPlay = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M8 5.5v13l10.5-6.5L8 5.5Z" fill="currentColor" />
  </Svg>
);

/** 「中」字：全部寫成中文 */
export const IconChinese = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M12 3v18M5 7h14v8H5V7Z" />
  </Svg>
);

/** 暫停播放（IconPause 是「依停頓」的聲波） */
export const IconHold = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M8.5 5.5v13M15.5 5.5v13" strokeWidth={3} />
  </Svg>
);

/** 再聽一次 */
export const IconReplay = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M4 12a8 8 0 1 0 2.6-5.9" />
    <path d="M4 4v4.5h4.5" />
  </Svg>
);

export const IconPencil = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M4 20l1-4.5L16.5 4a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L8.5 19 4 20Z" />
    <path d="m14.5 6 3.5 3.5" />
  </Svg>
);

export const IconPerson = (p: { size?: number }) => (
  <Svg {...p}>
    <circle cx="12" cy="8" r="4" />
    <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
  </Svg>
);

export const IconFilm = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M8 4v16M16 4v16M3 9h5M3 15h5M16 9h5M16 15h5" />
  </Svg>
);

export const IconList = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M9 6h11M9 12h11M9 18h11" />
    <path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" strokeWidth={2.6} />
  </Svg>
);

export const IconArrowRight = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M4.5 12h15" />
    <path d="m13.5 6 6 6-6 6" />
  </Svg>
);

export const IconArrowLeft = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M19.5 12h-15" />
    <path d="m10.5 6-6 6 6 6" />
  </Svg>
);

export const IconClock = (p: { size?: number }) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7v5l3.5 2" />
  </Svg>
);

export const IconBell = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2Z" />
    <path d="M10 21h4" />
  </Svg>
);

export const IconBellOff = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M6 16.5V11c0-1 .2-1.900.7-2.700M9.500 5.600A6 6 0 0 1 18 11v3.500M17 18.500H4.500l1.500-2" />
    <path d="M10 21h4M4 4l16 16" />
  </Svg>
);

export const IconKey = (p: { size?: number }) => (
  <Svg {...p}>
    <circle cx="8" cy="15.5" r="4.5" />
    <path d="m11.500 12.500 8-8M16 8l3 3" />
  </Svg>
);

export const IconGear = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </Svg>
);

export const IconAlert = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M12 4 2.800 20h18.400L12 4Z" />
    <path d="M12 10v4.500M12 17.300h.01" />
  </Svg>
);

/** 挑短片 */
export const IconScissors = (p: { size?: number }) => (
  <Svg {...p}>
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M8.600 7.700 20 16M8.600 16.300 20 8" />
  </Svg>
);

/** 從游標切開 */
export const IconSplit = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M12 3v18" strokeDasharray="3 3" />
    <path d="M9 12H3M6 9l-3 3 3 3M15 12h6M18 9l3 3-3 3" />
  </Svg>
);

export const IconGlobe = (p: { size?: number }) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
  </Svg>
);

export const IconSpell = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M3 16 7.500 5 12 16M4.700 12h5.600" />
    <path d="m13 17 3 3 5-7" />
  </Svg>
);

export const IconFolder = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
  </Svg>
);

export const IconTextSize = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M3 7V5h11v2M8.500 5v14M6.500 19h4" />
    <path d="M14 13v-1.500h7V13M17.500 11.500V19M16 19h3" />
  </Svg>
);

/** 要留 */
export const IconStar = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9Z" />
  </Svg>
);

export const IconCross = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="m6 6 12 12" />
    <path d="M18 6 6 18" />
  </Svg>
);

/** 停止錄音 */
export const IconStop = (p: { size?: number }) => (
  <Svg {...p}>
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </Svg>
);

/** 拍攝現場 */
export const IconClapper = (p: { size?: number }) => (
  <Svg {...p}>
    <path d="M4 10h16v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
    <path d="m4 10 .4-3.1a1.5 1.5 0 0 1 1.7-1.3L20 7.5V10" />
    <path d="m8.5 6 1.5 4" />
    <path d="m14 6.7 1.5 3.3" />
  </Svg>
);
