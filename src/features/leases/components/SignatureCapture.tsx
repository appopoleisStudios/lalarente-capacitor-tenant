import React, { useRef, useState, forwardRef, useImperativeHandle } from 'react';
import { View, StyleSheet, LayoutChangeEvent } from 'react-native';
import SignatureCanvas from 'react-native-signature-canvas';
import { isPadLaidOut, isUsableSignatureImage } from '../utils/signatureImage';
import { signaturePadHtml } from './signaturePadPage';

interface SignatureCaptureProps {
  onSave?: (signature: string) => void;
  onEmpty?: () => void;
  onBegin?: () => void;
  /** CT7-077: the pad returned no usable image; it has been reset. */
  onUnreadable?: (data: string, padDiag?: Record<string, unknown>) => void;
  /** CT7-077: strokes were drawn on a 0 px pad; it was cleared. Ask to sign again. */
  onReset?: () => void;
}

export interface SignatureCaptureRef {
  clearSignature: () => void;
  readSignature: () => void;
}

const SignatureCapture = forwardRef<SignatureCaptureRef, SignatureCaptureProps>(
  ({ onSave, onEmpty, onBegin, onUnreadable, onReset }, ref) => {
    const signatureRef = useRef<any>(null);
    // CT7-077: the canvas sizes its bitmap once, when its page loads. Mount it
    // only once the container has its real size — while the pop-up is still
    // opening it can be 0 high, and a 0 px canvas exports "data:," however
    // much the user draws.
    const [size, setSize] = useState<{ width: number; height: number } | null>(null);
    // Bumped to remount the canvas (fresh page, fresh bitmap size).
    const [generation, setGeneration] = useState(0);
    const drawn = useRef(false);
    // Sizes the pad page reports when its export would be empty (CT7-077).
    const padDiag = useRef<Record<string, unknown> | undefined>(undefined);

    useImperativeHandle(ref, () => ({
      clearSignature: () => {
        drawn.current = false;
        signatureRef.current?.clearSignature();
      },
      readSignature: () => {
        signatureRef.current?.readSignature();
      },
    }));

    const handleLayout = (e: LayoutChangeEvent) => {
      const width = Math.round(e.nativeEvent.layout.width);
      const height = Math.round(e.nativeEvent.layout.height);
      if (!isPadLaidOut(width, height)) return;
      setSize((prev) => {
        if (prev && prev.width === width && prev.height === height) return prev;
        // A resize remounts the canvas so its bitmap matches; once the user has
        // drawn, keep what they drew (a resize then would wipe it).
        if (prev && drawn.current) return prev;
        return { width, height };
      });
    };

    const handleSignature = (signature: string) => {
      if (!isUsableSignatureImage(signature)) {
        drawn.current = false;
        setGeneration((g) => g + 1);
        onUnreadable?.(signature, padDiag.current);
        padDiag.current = undefined;
        return;
      }
      onSave?.(signature);
    };

    const handleData = (json: string) => {
      try {
        const msg = JSON.parse(json);
        if (msg && msg.padDiag) padDiag.current = msg.padDiag;
        if (msg && msg.padReset) {
          drawn.current = false;
          onReset?.();
        }
      } catch {
        // not ours
      }
    };

    const handleEmpty = () => {
      onEmpty?.();
    };

    const handleBegin = () => {
      drawn.current = true;
      onBegin?.();
    };

    const webStyle = `
      .m-signature-pad {
        box-shadow: none;
        border: none;
      }
      .m-signature-pad--body {
        border: none;
      }
      .m-signature-pad--footer {
        display: none;
      }
      body,html {
        width: 100%;
        height: 100%;
      }
    `;

    return (
      <View testID="signature-capture" style={styles.container} onLayout={handleLayout}>
        {size && (
          <SignatureCanvas
            key={`${size.width}x${size.height}#${generation}`}
            ref={signatureRef}
            onOK={handleSignature}
            onEmpty={handleEmpty}
            onBegin={handleBegin}
            onGetData={handleData}
            customHtml={signaturePadHtml}
            descriptionText=""
            clearText="Clear"
            confirmText="Save"
            webStyle={webStyle}
            autoClear={false}
            imageType="image/png"
          />
        )}
      </View>
    );
  }
);

SignatureCapture.displayName = 'SignatureCapture';

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFF',
  },
});

export default SignatureCapture;
