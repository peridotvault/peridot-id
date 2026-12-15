import React from "react";
import { AbsoluteFill } from "remotion";
import { linearTiming, TransitionSeries } from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import { Bg } from "./anim";
import {
  BalancesScene,
  CloseScene,
  ExploreScene,
  ForecastScene,
  HookScene,
  InsightScene,
  MultiwalletScene,
  RebalanceScene,
} from "./scenes";

const SEQ = [250, 520, 460, 460, 640, 700, 760, 410] as const;
const TRANSITION = 18;

export const TOTAL_FRAMES = SEQ.reduce((a, b) => a + b, 0) - TRANSITION * (SEQ.length - 1);

const scenes = [
  HookScene,
  MultiwalletScene,
  BalancesScene,
  ExploreScene,
  InsightScene,
  ForecastScene,
  RebalanceScene,
  CloseScene,
];

export const PeridotIDVideo: React.FC = () => {
  return (
    <AbsoluteFill style={{ backgroundColor: "#0d0f0e" }}>
      <Bg />
      <TransitionSeries>
        {scenes.map((Scene, i) => (
          <React.Fragment key={i}>
            <TransitionSeries.Sequence durationInFrames={SEQ[i]}>
              <Scene />
            </TransitionSeries.Sequence>
            {i < scenes.length - 1 && (
              <TransitionSeries.Transition
                presentation={fade()}
                timing={linearTiming({ durationInFrames: TRANSITION })}
              />
            )}
          </React.Fragment>
        ))}
      </TransitionSeries>
    </AbsoluteFill>
  );
};
