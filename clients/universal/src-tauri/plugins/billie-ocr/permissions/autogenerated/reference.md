## Default Permission

Allows the on-device OCR commands `recognize`, `recognize_job` and `cancel` (Android: ML Kit bundled model, iOS: Apple Vision).
On desktop `recognize` exists but always fails with `unsupported_platform`.

#### This default permission set includes the following:

- `allow-recognize`
- `allow-recognize-job`
- `allow-cancel`

## Permission Table

<table>
<tr>
<th>Identifier</th>
<th>Description</th>
</tr>


<tr>
<td>

`billie-ocr:allow-cancel`

</td>
<td>

Enables the cancel command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-ocr:deny-cancel`

</td>
<td>

Denies the cancel command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-ocr:allow-recognize`

</td>
<td>

Enables the recognize command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-ocr:deny-recognize`

</td>
<td>

Denies the recognize command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-ocr:allow-recognize-job`

</td>
<td>

Enables the recognize_job command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`billie-ocr:deny-recognize-job`

</td>
<td>

Denies the recognize_job command without any pre-configured scope.

</td>
</tr>
</table>
