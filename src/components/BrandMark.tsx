import React from 'react';

/**
 * ShutDaCut's Playhead Slice freeform brand mark — warm ivory & charcoal film frame
 * cleanly split by a bold coral playhead blade with a Signal Amber cap.
 */
export const BrandMark: React.FC<{ size?: number; className?: string }> = ({
  size = 24,
  className = '',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 128 128"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-label="ShutDaCut"
  >
    <g transform="translate(-4, -3) rotate(-4 44 64)">
      <path
        d="M22 34H62L52 98H22C16.5 98 12 93.5 12 88V44C12 38.5 16.5 34 22 34Z"
        fill="#FAF5EA"
        stroke="#181920"
        strokeWidth="6.5"
        strokeLinejoin="round"
      />
      <rect x="20" y="45" width="9" height="8" rx="2.5" fill="#181920" />
      <rect x="20" y="61" width="9" height="8" rx="2.5" fill="#181920" />
      <rect x="20" y="77" width="9" height="8" rx="2.5" fill="#181920" />
      <rect
        x="35"
        y="48"
        width="17"
        height="34"
        rx="4"
        fill="#F28C28"
        stroke="#181920"
        strokeWidth="4.5"
      />
    </g>
    <g transform="translate(5, 4) rotate(4 84 64)">
      <path
        d="M76 34H106C111.5 34 116 38.5 116 44V88C116 93.5 111.5 98 106 98H66L76 34Z"
        fill="#2A2D3A"
        stroke="#181920"
        strokeWidth="6.5"
        strokeLinejoin="round"
      />
      <rect x="97" y="45" width="9" height="8" rx="2.5" fill="#FAF5EA" />
      <rect x="97" y="61" width="9" height="8" rx="2.5" fill="#FAF5EA" />
      <rect x="97" y="77" width="9" height="8" rx="2.5" fill="#FAF5EA" />
      <path
        d="M77 56L91 65L77 74Z"
        fill="#FF6B35"
        stroke="#FAF5EA"
        strokeWidth="3"
        strokeLinejoin="round"
      />
    </g>
    <line x1="71" y1="22" x2="57" y2="112" stroke="#181920" strokeWidth="13" strokeLinecap="round" />
    <line x1="71" y1="22" x2="57" y2="112" stroke="#FF6B35" strokeWidth="6.5" strokeLinecap="round" />
    <path
      d="M58 14H84L80 28L71 34L62 28Z"
      fill="#F28C28"
      stroke="#181920"
      strokeWidth="5.5"
      strokeLinejoin="round"
    />
  </svg>
);
