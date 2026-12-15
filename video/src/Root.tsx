import React from "react";
import { Composition } from "remotion";
import { PeridotIDVideo, TOTAL_FRAMES } from "./Video";
import { FPS, H, W } from "./theme";

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="PeridotID"
      component={PeridotIDVideo}
      durationInFrames={TOTAL_FRAMES}
      fps={FPS}
      width={W}
      height={H}
    />
  );
};
