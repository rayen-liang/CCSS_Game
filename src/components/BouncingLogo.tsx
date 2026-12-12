import React from "react";

interface BouncingLogoProps {
  size?: "sm" | "md" | "lg";
  onClick?: () => void;
  title?: string;
}

/**
 * Animated CCSS bouncing emblem shared across the game arena HUD, home, auth, and fullscreen header.
 */
export const BouncingLogo: React.FC<BouncingLogoProps> = ({
  size = "md",
  onClick,
  title = "CCSS 英文學習競技場",
}) => {
  const className = `ccss-bouncing-logo ccss-bouncing-logo--${size}`;
  const img = (
    <img
      src="/ccss-logo-animated.svg"
      alt="CCSS"
      className="ccss-bouncing-logo__img"
    />
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={`${className} is-clickable`}
        onClick={onClick}
        title={title}
        aria-label={title}
      >
        {img}
      </button>
    );
  }

  return (
    <span className={className} title={title}>
      {img}
    </span>
  );
};
