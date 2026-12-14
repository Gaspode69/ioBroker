'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { windowsEventScript } = require('../install/windows/diagWindowsSupport');

test('Windows event query distinguishes empty, populated, partial and failed logs without localized messages', { skip: process.platform !== 'win32' }, () => {
    for (const [system, application] of [['empty','empty'], ['event','event'], ['event','failed'], ['empty','failed'], ['failed','failed']]) {
        const fixture = `
function Get-WinEvent {
    [CmdletBinding()]
    param([hashtable]$FilterHashtable, [int]$MaxEvents)
    $mode = if ($FilterHashtable.LogName -eq 'System') {'${system}'} else {'${application}'}
    if ($mode -eq 'event') {
        [pscustomobject]@{LogName=$FilterHashtable.LogName; Level=2; ProviderName='Service Control Manager'; Id=7000; LevelDisplayName='Fehler'; TimeCreated=[datetime]'2026-12-14T12:00:00'}
    } else {
        $id = if ($mode -eq 'empty') {'NoMatchingEventsFound'} else {'AccessDenied'}
        $record = [System.Management.Automation.ErrorRecord]::new([Exception]::new('Beliebige lokalisierte Meldung'), $id, [System.Management.Automation.ErrorCategory]::PermissionDenied, $null)
        $PSCmdlet.ThrowTerminatingError($record)
    }
}
`;
        const script = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' + fixture + '& { ' + windowsEventScript() + ' } | ConvertTo-Json -Compress -Depth 6';
        const result = spawnSync('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], {encoding:'utf8', windowsHide:true, timeout:10000});
        assert.equal(result.status, 0, result.stderr);
        const data = JSON.parse(result.stdout);
        const count = [system,application].filter(mode => mode === 'event').length;
        const available = system !== 'failed' || application !== 'failed';
        assert.equal(data.Available, available);
        assert.equal(data.Complete, system !== 'failed' && application !== 'failed');
        assert.equal(data.Sampled, available ? count : null);
        assert.equal(data.Errors, available ? count : null);
        assert.equal(data.Critical, available ? 0 : null);
        assert.equal(data.ServiceControlErrors, available ? count : null);
        for (const [index,mode] of [system,application].entries()) {
            assert.equal(data.Logs[index].Available, mode !== 'failed');
            assert.equal(data.Logs[index].Count, mode === 'failed' ? null : mode === 'event' ? 1 : 0);
            assert.equal(data.Logs[index].ErrorCategory, mode === 'failed' ? 'PermissionDenied' : null);
        }
        assert.equal(data.Groups.length, count);
        assert.ok(!result.stdout.includes('Beliebige lokalisierte Meldung'));
    }
});
