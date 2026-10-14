"""独立中文识别器复核音素替换，模型必须已安装在本机。"""
import json
import sys
import wave
from pathlib import Path


def main():
    import numpy as np
    import sherpa_onnx
    root = Path(sys.argv[1])
    recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
        model=str(root / 'model.int8.onnx'), tokens=str(root / 'tokens.txt'),
        num_threads=4, language='zh', use_itn=False)
    for line in sys.stdin:
        try:
            path = json.loads(line)
            with wave.open(path) as source:
                if source.getsampwidth() != 2 or source.getnchannels() != 1:
                    raise ValueError('复核只支持单声道 s16 PCM')
                samples = np.frombuffer(source.readframes(source.getnframes()), dtype=np.int16)
                rate = source.getframerate()
            stream = recognizer.create_stream()
            stream.accept_waveform(rate, samples.astype(np.float32) / 32768)
            recognizer.decode_stream(stream)
            result = {'text': stream.result.text}
        except Exception as error:
            result = {'error': str(error)}
        print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
