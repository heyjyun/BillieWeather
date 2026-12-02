## Default Permission

Allows the on-device voice input commands `capability`, `start`, `stop` and `cancel`
(macOS: Apple Speech framework; iOS/Android: the same framework and SpeechRecognizer through the
mobile plugin bridge). Windows and Linux have no backend yet; `capability` always reports false there.

#### This default permission set includes the following:

- `allow-capability`
- `allow-start`
- `allow-stop`
- `allow-cancel`

## Permission Table

<table>
<tr>
<th>Identifier</th>
<th>Description</th>
</tr>


<tr>
<td>

`billie-speech:allow-cancel`

</td>
<td>

Enables the cancel command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-speech:deny-cancel`

</td>
<td>

Denies the cancel command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-speech:allow-capability`

</td>
<td>

Enables the capability command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-speech:deny-capability`

</td>
<td>

Denies the capability command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-speech:allow-start`

</td>
<td>

Enables the start command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-speech:deny-start`

</td>
<td>

Denies the start command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-speech:allow-stop`

</td>
<td>

Enables the stop command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-speech:deny-stop`

</td>
<td>

Denies the stop command without any pre-configured scope.

</td>
</tr>
</table>
