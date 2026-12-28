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
    if minimum != 24 or target != 34 or (maximum and int(maximum) < 34):
        raise ValueError('Release requires minSdk=24 and targetSdk=34')
    app = root.find('application')
    if app is None:
        raise ValueError('Missing application')
    if any(element.get(ANDROID + 'testOnly', 'false').lower() == 'true' for element in root.iter()):
        raise ValueError('Release manifest must not set android:testOnly=true')
    if app.get(ANDROID + 'extractNativeLibs') != 'true':
        raise ValueError('Release requires explicit extractNativeLibs=true')
    permission_tags = ('uses-permission', 'uses-permission-sdk-23', 'uses-permission-sdk-m')
    permission_names = []
    for tag in permission_tags:
        permission_names.extend(element.get(ANDROID + 'name', '') for element in root.findall(tag))
    seen_permissions = set()
    duplicate_permissions = set()
    for name in permission_names:
        if name in seen_permissions:
            duplicate_permissions.add(name)
        seen_permissions.add(name)
    if duplicate_permissions:
        raise ValueError('Duplicate merged permissions: ' + ', '.join(sorted(duplicate_permissions)))
    components = []
    seen_components = set()
    for tag in ('activity', 'activity-alias', 'service', 'receiver', 'provider'):
        for element in app.findall(tag):
            name = element.get(ANDROID + 'name', '')
            key = (tag, name)
            if key in seen_components:
                raise ValueError(f'Duplicate merged {tag} component: {name}')
            seen_components.add(key)
            exported = element.get(ANDROID + 'exported')
            if tag != 'provider' and exported not in ('true', 'false'):
                raise ValueError(f'{tag} {name} lacks explicit android:exported')
            if tag == 'activity' and exported == 'true' and not element.findall('intent-filter'):
                raise ValueError(f'Exported activity {name} has no intent-filter')
            components.append(name)
    if 'com.jarvis.phone.WakeWordService' not in components:
        raise ValueError('Missing wake microphone service')
    print(f'PASS: merged manifest minSdk={minimum}, targetSdk={target}, '
          f'extractNativeLibs={app.get(ANDROID + "extractNativeLibs")}; '
          f'{len(components)} components have explicit exported')


if __name__ == '__main__':
    try:
        verify(open(sys.argv[1], encoding='utf-8').read())
    except (ValueError, ET.ParseError) as error:
        print('::error::' + str(error))
        raise SystemExit(1)
