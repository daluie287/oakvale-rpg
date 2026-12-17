import { Component, lazy, Suspense, useState, type ReactNode } from 'react';
import { webglAvailable } from '../world/constants.ts';
import Viewport2D from './Viewport2D.tsx';
import type { ViewportProps } from './viewportTypes.ts';

const WorldViewport3D = lazy(() => import('./WorldViewport3D.tsx'));

class Boundary extends Component<{ fallback: ReactNode; onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

let webglOk: boolean | null = null;

/** Picks the 3D viewport when possible; seamlessly falls back to 2D. */
export default function Viewport(props: ViewportProps & { use3D: boolean; onWebGLFail?: () => void }) {
  const [failed, setFailed] = useState(false);
  if (webglOk === null) webglOk = webglAvailable();
  const { use3D, onWebGLFail, ...rest } = props;
  const fail = () => {
    setFailed(true);
    onWebGLFail?.();
  };
  const flat = <Viewport2D {...rest} />;
  if (!use3D || !webglOk || failed) return flat;
  return (
    <Boundary fallback={flat} onError={fail}>
      <Suspense fallback={flat}>
        <WorldViewport3D {...rest} onError={fail} />
      </Suspense>
    </Boundary>
  );
}
