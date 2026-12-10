import React from "react";

interface IconProps {
  size?: number;
  className?: string;
}

export const SparkleIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <path
      d="M8 1.5L9.5 6.5L14.5 8L9.5 9.5L8 14.5L6.5 9.5L1.5 8L6.5 6.5L8 1.5Z"
      fill="currentColor"
    />
  </svg>
);

export const FocusMarkerIcon: React.FC<IconProps> = ({ size = 11, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 12 12"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <path d="M3 2L9.5 6L3 10V2Z" fill="currentColor" />
  </svg>
);

export const SearchIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    className={className}
    aria-hidden="true"
  >
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5L14 14" strokeLinecap="round" />
  </svg>
);

export const ChevronIcon: React.FC<IconProps & { open?: boolean }> = ({
  size = 11,
  open = false,
  className,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    className={className}
    style={{ transform: open ? "rotate(90deg)" : undefined, flexShrink: 0 }}
    aria-hidden="true"
  >
    <path d="M4.2 2.5L7.8 6L4.2 9.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ThumbUpIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    className={className}
    aria-hidden="true"
  >
    <path
      d="M5.5 7.5L8.2 2.5C9 2.5 9.8 3.2 9.8 4.2V6.5H13C13.8 6.5 14.3 7.2 14.1 8L13.1 12.6C13 13.1 12.5 13.5 12 13.5H5.5M5.5 7.5V13.5M5.5 7.5H2.8C2.4 7.5 2 7.8 2 8.2V12.8C2 13.2 2.4 13.5 2.8 13.5H5.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const ThumbDownIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    className={className}
    aria-hidden="true"
  >
    <path
      d="M5.5 8.5L8.2 13.5C9 13.5 9.8 12.8 9.8 11.8V9.5H13C13.8 9.5 14.3 8.8 14.1 8L13.1 3.4C13 2.9 12.5 2.5 12 2.5H5.5M5.5 8.5V2.5M5.5 8.5H2.8C2.4 8.5 2 8.2 2 7.8V3.2C2 2.8 2.4 2.5 2.8 2.5H5.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const GearIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    className={className}
    aria-hidden="true"
  >
    <circle cx="8" cy="8" r="2.2" />
    <path
      d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"
      strokeLinecap="round"
    />
  </svg>
);

export const DotsIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <circle cx="3.5" cy="8" r="1.2" />
    <circle cx="8" cy="8" r="1.2" />
    <circle cx="12.5" cy="8" r="1.2" />
  </svg>
);

export const ArrowUpIcon: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    className={className}
    aria-hidden="true"
  >
    <path d="M8 12.8V3.2M4 7.2L8 3.2l4 4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const StopSquareIcon: React.FC<IconProps> = ({ size = 11, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 12 12"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <rect x="2.5" y="2.5" width="7" height="7" rx="1.2" />
  </svg>
);
