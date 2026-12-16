#!/usr/bin/env python3
"""Validate apkanalyzer's decoded, merged release manifest for Android 14."""
import sys
import xml.etree.ElementTree as ET

ANDROID = '{http://schemas.android.com/apk/res/android}'


def verify(text):
    root = ET.fromstring(text)
    sdk = root.find('uses-sdk')
    if sdk is None:
        raise ValueError('Missing uses-sdk')
    minimum = int(sdk.get(ANDROID + 'minSdkVersion', '1'))
    target = int(sdk.get(ANDROID + 'targetSdkVersion', '1'))
    maximum = sdk.get(ANDROID + 'maxSdkVersion')
    if not (minimum <= 34 <= target) or (maximum and int(maximum) < 34):
        raise ValueError('SDK range excludes Android 14 or target is below API 34')
    app = root.find('application')
    if app is None:
        raise ValueError('Missing application')
    components = []
    for tag in ('activity', 'activity-alias', 'service', 'receiver'):
        for element in app.findall(tag):
            name = element.get(ANDROID + 'name', '')
            if element.get(ANDROID + 'exported') not in ('true', 'false'):
                raise ValueError(f'{tag} {name} lacks explicit android:exported')
            components.append(name)
    if 'com.jarvis.phone.WakeWordService' not in components:
        raise ValueError('Missing wake microphone service')
    print(f'PASS: merged manifest minSdk={minimum}, targetSdk={target}; '
          f'{len(components)} components have explicit exported')


if __name__ == '__main__':
    try:
        verify(open(sys.argv[1], encoding='utf-8').read())
    except (ValueError, ET.ParseError) as error:
        print('::error::' + str(error))
        raise SystemExit(1)
